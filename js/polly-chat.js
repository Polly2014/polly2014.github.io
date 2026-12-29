// Polly Chat — one persisted turn per question, one active request per conversation.
class PollyChat {
    constructor(options = {}) {
        this.apiUrl = options.apiUrl || 'https://chat.polly.wang';
        this.MAX_IMAGES = 4;
        this.MAX_TURNS = 25;
        this.EXPIRE_MS = 24 * 60 * 60 * 1000;
        this.turns = [];
        this.lastGestures = new Map();
        this.pendingImages = [];
        this.processingImages = 0;
        this.active = null;
        this.container = document.querySelector('.polly-chat');
        this.chatBox = document.getElementById('chat-box');
        this.input = document.getElementById('user-input');
        this.sendBtn = document.getElementById('send-button');
        this.imagePreview = document.getElementById('image-preview-container');
        this.newChatBtn = document.getElementById('new-chat-btn');
        this.notice = document.getElementById('chat-notice');
        this.conversationId = this.conversationKey();
        this.bindEvents();
        this.setupWelcome();
        this.historyReady = this.restoreHistory(this.conversationId);
        this.promptReady = this.loadPrompt();
        if (this.input.form.dataset.pending) {
            this.input.readOnly = false;
            this.notice.textContent = '';
            this.send();
        }
    }

    get isStreaming() {
        return !!this.active;
    }

    async loadPrompt() {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
            const response = await fetch('/polly-prompt.json', { signal: controller.signal });
            if (!response.ok) throw new Error(`Prompt HTTP ${response.status}`);
            const data = await response.json();
            if (!data.system_prompt?.trim()) throw new Error('Empty system prompt');
            return data.system_prompt;
        } catch (error) {
            console.warn('Polly Chat: prompt unavailable', error);
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    bindEvents() {
        this.input.addEventListener('compositionstart', () => { this.composing = true; });
        this.input.addEventListener('compositionend', () => { this.composing = false; });
        this.input.addEventListener('keydown', event => {
            if (event.key === 'Enter' && event.shiftKey && !event.isComposing) event.preventDefault();
        });
        this.input.addEventListener('paste', event => {
            for (const item of event.clipboardData.items) {
                if (!item.type.startsWith('image/')) continue;
                event.preventDefault();
                const file = item.getAsFile();
                if (file) this.processImage(file);
            }
        });
        this.newChatBtn.addEventListener('click', () => this.newChat());
        this.chatBox.addEventListener('scroll', () => {
            const box = this.chatBox;
            this.follow = box.scrollHeight - box.clientHeight - box.scrollTop < 48;
        }, { passive: true });
        // A page can unload before the last IndexedDB transaction commits.
        window.addEventListener('pagehide', () => {
            const turn = this.active?.turn || this.saving;
            if (!turn) return;
            try {
                sessionStorage.setItem('polly_pending', JSON.stringify({ session: this.conversationId, turn, time: Date.now() }));
            } catch (error) {
                this.storageError(error);
            }
        });
        document.querySelectorAll('.welcome-chips .chip').forEach(chip => {
            chip.addEventListener('click', () => {
                if (typeof gtag === 'function') {
                    gtag('event', 'chat_chip_click', {
                        chip_label: chip.textContent.trim(),
                        chip_action: chip.dataset.action || 'send_message'
                    });
                }
                if (chip.dataset.action === 'upload-image') {
                    const picker = document.createElement('input');
                    picker.type = 'file';
                    picker.accept = 'image/*';
                    picker.onchange = () => {
                        if (picker.files[0]) this.processImage(picker.files[0]);
                    };
                    picker.click();
                } else if (chip.dataset.msg && !this.processingImages) {
                    this.input.value = chip.dataset.msg;
                    this.send();
                }
            });
        });
    }

    setupWelcome() {
        const subtitle = document.getElementById('welcome-subtitle');
        const hour = new Date().getHours();
        if (hour >= 5 && hour < 9) {
            subtitle.textContent = 'An early bird coder, rare sight ☀️';
        } else if (hour >= 9 && hour < 12) {
            subtitle.textContent = 'Polly\'s digital twin, good morning ☕';
        } else if (hour >= 12 && hour < 14) {
            subtitle.textContent = 'Lunch break, let\'s chat 🍜';
        } else if (hour >= 14 && hour < 18) {
            subtitle.textContent = 'Polly\'s digital twin, always online ☕';
        } else if (hour >= 18 && hour < 22) {
            subtitle.textContent = 'After hours, time to unwind 🌆';
        } else {
            subtitle.textContent = 'Night owl mode, online 🌙';
        }
        subtitle.classList.add('ready');
        document.getElementById('welcome-chips').classList.add('ready');
        const chip = document.querySelector('.welcome-chips .chip-dynamic');
        fetch('/latest-post.json')
            .then(response => {
                if (!response.ok) throw new Error(`Latest post HTTP ${response.status}`);
                return response.json();
            })
            .then(({ title }) => {
                if (!title) throw new Error('Missing latest post title');
                chip.textContent = `🔬 ${title.length > 12 ? title.slice(0, 12) + '…' : title}`;
                chip.dataset.msg = `聊聊你最新的博文《${title}》`;
            })
            .catch(error => console.warn('Polly Chat: latest post unavailable', error));
    }

    async processImage(file) {
        if (file.size > 10 * 1024 * 1024) return alert('Image too large (max 10MB)');
        if (this.pendingImages.length + this.processingImages >= this.MAX_IMAGES) {
            return alert(`Up to ${this.MAX_IMAGES} images allowed`);
        }
        const session = this.conversationId;
        this.processingImages++;
        this.sendBtn.disabled = true;
        const url = URL.createObjectURL(file);
        try {
            const image = new Image();
            image.src = url;
            await image.decode();
            if (session !== this.conversationId) return;
            const scale = Math.min(1, 800 / Math.max(image.width, image.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(image.width * scale));
            canvas.height = Math.max(1, Math.round(image.height * scale));
            canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
            let data;
            for (let quality = 7; quality >= 3; quality--) {
                data = canvas.toDataURL('image/jpeg', quality / 10).split(',')[1];
                if (data.length <= 60000) break;
            }
            this.pendingImages.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } });
            this.showImagePreview();
            this.input.focus();
        } catch (error) {
            if (session === this.conversationId) {
                console.error('Image processing failed', error);
                alert('Failed to process image');
            }
        } finally {
            URL.revokeObjectURL(url);
            if (session === this.conversationId) {
                this.processingImages--;
                this.sendBtn.disabled = this.isStreaming || this.processingImages > 0;
            }
        }
    }

    showImagePreview() {
        const count = this.pendingImages.length;
        this.imagePreview.classList.toggle('visible', count > 0);
        this.imagePreview.replaceChildren();
        if (!count) return;
        const thumbnails = this.pendingImages.map(({ source }, index) => `
            <div class="preview-wrapper">
                <img src="data:image/jpeg;base64,${source.data}" alt="Preview ${index + 1}" class="preview-image">
                <button class="preview-remove" aria-label="Remove image ${index + 1}">
                    <svg class="icon"><use href="#i-times"/></svg>
                </button>
            </div>
        `).join('');
        this.imagePreview.innerHTML = `<div class="preview-list">${thumbnails}</div>
            <span class="preview-count">${count}/${this.MAX_IMAGES}${count === this.MAX_IMAGES ? ' (max)' : ''}</span>`;
        this.imagePreview.querySelectorAll('.preview-remove').forEach((button, index) => {
            button.onclick = () => {
                this.pendingImages.splice(index, 1);
                this.showImagePreview();
            };
        });
    }

    getTimeContext() {
        const now = new Date();
        const hour = now.getHours();
        const min = String(now.getMinutes()).padStart(2, '0');
        const day = now.toLocaleDateString('en-US', { weekday: 'long' });
        const dateStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
        let period;
        if (hour >= 6 && hour < 12) period = 'morning';
        else if (hour >= 12 && hour < 14) period = 'noon';
        else if (hour >= 14 && hour < 18) period = 'afternoon';
        else if (hour >= 18 && hour < 22) period = 'evening';
        else period = 'late night';
        return `\n\n## Current Time\nVisitor's local time: ${dateStr}, ${period}, ${hour}:${min}, ${day}. Adjust greeting and tone accordingly.`;
    }

    send() {
        const text = this.input.value.trim();
        const images = this.pendingImages;
        if (this.composing || this.isStreaming || this.processingImages || (!text && !images.length)) return;
        const user = images.length ? [...images] : text;
        if (images.length && text) user.push({ type: 'text', text });
        this.input.value = '';
        this.pendingImages = [];
        this.showImagePreview();
        const turn = { id: crypto.randomUUID(), user, content: '', attempts: 0 };
        this.turns.push(turn);
        this.follow = true;
        const view = this.appendTurn(turn, this.chatBox);
        this.run(turn, view);
    }

    requestMessages(turn) {
        // Only completed pairs before this turn belong in its model context.
        const messages = [];
        for (const prior of this.turns) {
            if (prior === turn) break;
            if (prior.state === 'completed') {
                messages.push({ role: 'user', content: prior.user }, { role: 'assistant', content: prior.content });
            }
        }
        return [...messages.slice(-2 * (this.MAX_TURNS - 1)), { role: 'user', content: turn.user }];
    }

    async run(turn, view) {
        if (this.active || turn.retryAt > Date.now()) return;
        this.chatBox.querySelectorAll('.chat-error-retry:enabled').forEach(button => {
            button.disabled = true;
            button.dataset.busy = 'true';
        });
        const run = { turn, view, started: Date.now(), controller: new AbortController() };
        this.active = run;
        this.promptReady ??= this.loadPrompt();
        this.input.disabled = this.sendBtn.disabled = true;
        turn.state = 'pending';
        turn.status = turn.retryAt = 0;
        turn.trace = { events: [], elapsed_ms: null };
        view.error.replaceChildren();
        this.updateProgress(run, true);
        try {
            await this.historyReady;
            if (this.active !== run) return;
            if (!turn.attempts) {
                const images = Array.isArray(turn.user) ? turn.user.filter(part => part.type === 'image').length : 0;
                const text = images ? turn.user.find(part => part.type === 'text')?.text : turn.user;
                this.syncMessage('user', text || `[${images} image${images > 1 ? 's' : ''}]`, images);
                if (typeof gtag === 'function') {
                    const type = images ? 'image' : 'text';
                    if (this.turns.length === 1) gtag('event', 'chat_start', { message_type: type, first_message: text?.slice(0, 100) || '[image]' });
                    gtag('event', 'chat_message', { message_index: this.turns.length * 2 - 1, message_type: type, has_images: !!images, image_count: images });
                }
            }
            turn.attempts++;
            this.saveHistory(turn);
            const prompt = await this.promptReady;
            if (this.active !== run) return;
            if (!prompt) {
                this.promptReady = null;
                throw new Error('Chat prompt unavailable');
            }
            const body = JSON.stringify({
                system: prompt + this.getTimeContext(),
                messages: this.requestMessages(turn),
                stream: true
            });
            try {
                await this.stream(run, body);
            } catch (error) {
                if (this.active !== run || !error.retryable || error.retryAfter > 2) throw error;
                turn.state = 'retrying';
                this.updateProgress(run, true);
                this.saveHistory(turn);
                await new Promise(resolve => {
                    const timer = setTimeout(resolve, 2000);
                    run.controller.signal.addEventListener('abort', () => {
                        clearTimeout(timer);
                        resolve();
                    }, { once: true });
                });
                if (this.active !== run) return;
                turn.attempts++;
                turn.trace = { events: [], elapsed_ms: null };
                await this.stream(run, body);
            }
            if (this.active !== run) return;
            turn.state = 'completed';
            turn.trace.total_ms = Date.now() - run.started;
            this.syncMessage('assistant', turn.content, 0, turn.trace);
        } catch (error) {
            if (this.active !== run) return;
            console.warn('Polly Chat: reply interrupted', error);
            turn.state = turn.content || error.interrupted ? 'interrupted' : 'failed';
            turn.status = error.status || 0;
            if (error.retryAfter > 0) turn.retryAt = Date.now() + error.retryAfter * 1000;
            this.showError(turn, view);
        } finally {
            clearTimeout(run.progressTimer);
            if (this.active === run) {
                this.active = null;
                this.chatBox.querySelectorAll('.chat-error-retry[data-busy]').forEach(button => {
                    delete button.dataset.busy;
                    button.disabled = false;
                });
                this.input.disabled = false;
                this.sendBtn.disabled = this.processingImages > 0;
                this.updateProgress(run, true);
                this.saveHistory(turn);
                if (matchMedia('(pointer: fine)').matches && document.activeElement === document.body) {
                    this.input.focus({ preventScroll: true });
                }
            }
        }
    }

    responseError(status, delay, retryable) {
        const error = new Error(`Chat request failed (${status})`);
        error.status = Number(status);
        error.retryAfter = Number(delay) || Math.max(0, (Date.parse(delay) - Date.now()) / 1000) || 0;
        error.retryable = retryable !== false && [502, 503, 504].includes(error.status);
        return error;
    }

    async stream(run, body) {
        const { turn, view, controller } = run;
        const attempt = new AbortController();
        const cancel = () => attempt.abort();
        controller.signal.addEventListener('abort', cancel, { once: true });
        let deadline = setTimeout(cancel, 15000);
        const total = setTimeout(cancel, 100000);
        const progress = () => {
            clearTimeout(deadline);
            deadline = setTimeout(cancel, 35000);
        };
        let answer = '';
        let openAI = false;
        try {
            const headers = { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' };
            // D1's most recent messages may include failed or later turns than the one being retried.
            if (turn === this.turns.at(-1) && this.turns.every(item => item === turn || item.state === 'completed')) {
                headers['X-Conversation-Id'] = this.conversationId;
            }
            const response = await fetch(`${this.apiUrl}/v1/messages`, {
                method: 'POST',
                headers,
                body, signal: attempt.signal
            });
            if (!response.ok) throw this.responseError(response.status, response.headers.get('Retry-After'));
            progress();
            for await (const { name, data } of this.events(response.body)) {
                if (this.active !== run || attempt.signal.aborted) throw new Error('Request stopped');
                if (name === 'error' || data.type === 'error') {
                    const info = data.error || data;
                    throw this.responseError(info.status || 502, info.retry_after, info.retryable);
                }
                if (data.type === 'message_stop' || (openAI && data === '[DONE]')) {
                    if (answer.trim()) return;
                    break;
                }
                if (name === 'status' && data.phase) {
                    progress();
                    turn.trace.events.push(data);
                    if (turn.state !== 'streaming') turn.state = 'thinking';
                    this.updateProgress(run);
                    this.scheduleSave();
                    continue;
                }
                if (data.choices?.length) openAI = true;
                const delta = data.type === 'content_block_delta' ? data.delta?.text : data.choices?.[0]?.delta?.content;
                if (!delta) continue;
                progress();
                const first = !answer;
                answer += delta;
                // Keep a previous partial answer visible until the replacement actually starts.
                turn.content = answer;
                turn.state = 'streaming';
                if (first) turn.trace.elapsed_ms = Date.now() - run.started;
                this.renderAnswer(turn, view);
                if (first) {
                    this.updateProgress(run, true);
                    this.saveHistory(turn);
                } else {
                    this.scheduleSave();
                }
                this.scrollToBottom();
            }
            throw Object.assign(new Error('Incomplete reply'), { interrupted: true });
        } finally {
            clearTimeout(deadline);
            clearTimeout(total);
            controller.signal.removeEventListener('abort', cancel);
            attempt.abort();
        }
    }

    async *events(body) {
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        try {
            while (true) {
                const { value, done } = await reader.read();
                buffer += decoder.decode(value, { stream: !done });
                const frames = buffer.split(/\r?\n\r?\n/);
                buffer = done ? '' : frames.pop();
                for (const frame of frames) {
                    let name = 'message';
                    const lines = [];
                    for (const line of frame.split(/\r?\n/)) {
                        if (line.startsWith('event:')) name = line.slice(6).trim();
                        if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''));
                    }
                    const raw = lines.join('\n');
                    if (raw) yield { name, data: raw === '[DONE]' ? raw : JSON.parse(raw) };
                }
                if (done) return;
            }
        } finally {
            reader.releaseLock();
        }
    }

    appendTurn(turn, parent) {
        this.container.classList.add('expanded');
        this.chatBox.classList.add('expanded');
        this.newChatBtn.style.display = 'inline-flex';
        const question = document.createElement('div');
        question.className = 'message-container user-message';
        const bubble = document.createElement('div');
        bubble.className = 'chat-bubble user';
        question.append(bubble);
        if (Array.isArray(turn.user)) {
            const images = document.createElement('div');
            images.className = 'chat-images';
            for (const part of turn.user) {
                if (part.type !== 'image') continue;
                const image = new Image();
                image.src = `data:${part.source.media_type};base64,${part.source.data}`;
                image.className = 'chat-image';
                image.alt = 'Uploaded';
                image.onload = () => this.scrollToBottom();
                images.append(image);
            }
            bubble.append(images);
            const text = turn.user.find(part => part.type === 'text')?.text;
            if (text) bubble.insertAdjacentHTML('beforeend', this.renderMarkdown(text));
        } else {
            bubble.innerHTML = this.renderMarkdown(turn.user);
        }
        const reply = document.createElement('div');
        reply.className = 'message-container polly-message';
        reply.innerHTML = `
            <div class="chat-avatar"><img src="/images/polly.png" alt="Polly"></div>
            <div class="assistant-block">
                <div class="trace-stack">
                    <button type="button" class="trace-summary" aria-expanded="false">
                        <span class="trace-summary-text" role="status"></span>
                    </button>
                    <div class="trace-details" hidden></div>
                </div>
                <div class="chat-bubble polly chat-answer" hidden></div>
                <div class="chat-error" role="alert"></div>
            </div>`;
        const view = {
            stack: reply.querySelector('.trace-stack'),
            button: reply.querySelector('.trace-summary'),
            label: reply.querySelector('.trace-summary-text'),
            details: reply.querySelector('.trace-details'),
            answer: reply.querySelector('.chat-answer'),
            error: reply.querySelector('.chat-error')
        };
        view.details.id = `steps-${turn.id}`;
        view.button.setAttribute('aria-controls', view.details.id);
        view.button.onclick = () => {
            view.details.hidden = !view.details.hidden;
            view.button.setAttribute('aria-expanded', String(!view.details.hidden));
        };
        parent.append(question, reply);
        return view;
    }

    renderMarkdown(text) {
        if (!window.marked || !window.DOMPurify) {
            const plain = document.createElement('div');
            plain.textContent = text;
            return plain.innerHTML.replace(/\n/g, '<br>');
        }
        const escaped = text.replace(/(`[^`]*`)|(<\/?[a-zA-Z][^>]*>)/g,
            (match, code) => code ? code : match.replace(/</g, '&lt;').replace(/>/g, '&gt;'));
        return DOMPurify.sanitize(marked.parse(escaped), { USE_PROFILES: { html: true } });
    }

    renderAnswer(turn, view) {
        view.answer.hidden = !turn.content;
        view.answer.innerHTML = this.renderMarkdown(turn.content);
    }

    toolSteps(events) {
        const steps = [];
        for (const event of events) {
            if (!['tool_start', 'tool_call', 'tool_result'].includes(event.phase)) continue;
            let step = event.call_id
                ? steps.find(item => item.call_id === event.call_id && item.round === event.round)
                : steps.find(item => item.tool === event.tool && !item.finished && event.phase === 'tool_result');
            if (!step) {
                step = {};
                steps.push(step);
            }
            Object.assign(step, event);
            step.finished = event.phase === 'tool_result';
        }
        return steps;
    }

    gesture(run, phase, choices) {
        // A tool can emit several events for the same action. Pick its wording only once.
        if (run.phase !== phase) {
            const pool = choices.filter(text => text !== this.lastGestures.get(phase));
            run.phase = phase;
            run.gesture = pool[Math.floor(Math.random() * pool.length)];
            this.lastGestures.set(phase, run.gesture);
        }
        return run.gesture;
    }

    waitingLabel(run, steps, current) {
        const last = steps.at(-1);
        const thinking = run.turn.trace.events.at(-1)?.phase === 'thinking';
        // Keep the same gesture across start, arguments and result, even for a cache hit.
        const action = current || (last?.ok && last.count > 0 && !thinking && last);
        if (action?.tool === 'get_article') {
            if (steps.some(step => step !== action && step.tool === 'get_article' && step.ok)) return '再翻翻另一篇…';
            return this.gesture(run, 'read', ['让我再读一遍…', '仔细瞧瞧这篇…']);
        }
        if (action) {
            if (steps.some(step => step !== action && step.finished)) return '我再翻翻…';
            return this.gesture(run, 'search', ['翻翻我的博客…', '我去博客里找找…', '翻翻以前写的东西…']);
        }
        const remaining = run.started + 8000 - Date.now();
        if (remaining <= 0) return this.gesture(run, 'long', ['还在琢磨…', '容我再想一会儿…']);
        run.progressTimer = setTimeout(() => this.updateProgress(run, true), remaining);
        if (steps.length) {
            if (last.ok && last.count > 0 && last.tool !== 'get_article') {
                return this.gesture(run, 'read', ['找到了，让我看看…', '翻到了，再瞧瞧…']);
            }
            return this.gesture(run, 'compose', ['捋一捋思路…', '我想想怎么说…']);
        }
        const choices = ['让我想想…', '唔…', '我琢磨一下…'];
        if (typeof run.turn.user === 'string' && /^(随便聊聊|聊点什么|讲个笑话)[吧呀～~？?！!。]*$/.test(run.turn.user)) {
            choices.push('挠挠头…');
        }
        return this.gesture(run, 'think', choices);
    }

    updateProgress(run, immediate = false) {
        const { turn, view } = run;
        clearTimeout(run.progressTimer);
        const wait = (run.updated || 0) + 550 - Date.now();
        if (!immediate && wait > 0) {
            run.progressTimer = setTimeout(() => this.updateProgress(run, true), wait);
            return;
        }
        run.updated = Date.now();
        const steps = this.toolSteps(turn.trace?.events || []);
        const current = steps.find(step => !step.finished);
        const live = this.active === run;
        const answering = turn.state === 'streaming' || turn.state === 'completed';
        const elapsed = turn.trace?.elapsed_ms;
        const failures = steps.some(step => !step.ok && step.finished);
        const articles = new Set(steps.filter(step => step.tool === 'get_article' && step.ok && step.count !== 0)
            .map(step => step.url || step.input?.slug || step.call_id));
        view.stack.hidden = !steps.length && (answering ? (elapsed ?? 0) < 3000 : !live);
        view.stack.classList.toggle('running', live);
        view.button.disabled = !steps.length;
        let label;
        if (turn.state === 'retrying') {
            label = '刚才断了一下，正在重试…';
        } else if (live && (!answering || current)) {
            label = this.waitingLabel(run, steps, current);
        } else {
            label = answering && elapsed != null ? `想了 ${Math.max(1, Math.round(elapsed / 1000))} 秒` : '查看刚才的过程';
            if (articles.size) label += ` · 翻了 ${articles.size} 篇文章`;
            if (failures) label += steps.some(step => step.ok) ? ' · 部分查阅失败' : ' · 查阅失败';
        }
        if (view.label.textContent !== label) view.label.textContent = label;
        const rows = steps.map(step => {
            const row = document.createElement('div');
            row.className = 'trace-step';
            const failed = step.finished && !step.ok;
            const reading = step.tool === 'get_article';
            const read = reading && step.ok && step.count !== 0;
            const article = step.title ? `《${step.title}》` : '文章';
            const title = reading ? `${read ? '重读了' : '翻看'}${article}`
                : step.tool === 'get_recent_posts' ? '看看最近写的文章'
                : step.ok ? '翻了翻博客' : '翻博客';
            const canLink = read && /^https:\/\/baoli\.wang\/[^/]/.test(step.url);
            const name = document.createElement(canLink ? 'a' : 'span');
            if (canLink) {
                name.href = step.url;
                name.target = '_blank';
                name.rel = 'noopener';
            }
            name.textContent = title;
            const result = document.createElement('span');
            result.textContent = !step.finished ? (live && turn.state !== 'retrying' ? '…' : '未完成')
                : failed ? '查阅失败' : read ? '' : !step.count ? '没找到' : `找到 ${step.count} 篇`;
            row.classList.toggle('failed', failed);
            row.append(name, result);
            return row;
        });
        view.details.replaceChildren(...rows);
        this.scrollToBottom();
    }

    showError(turn, view) {
        const message = document.createElement('div');
        message.textContent = turn.content ? '刚才没说完，前面说的还在。'
            : turn.state === 'interrupted' ? '上次没能说完，再试一次吧。'
            : turn.status === 429 ? '请求较多，请稍后重试。'
            : [401, 403].includes(turn.status) ? '聊天服务暂时无法授权。'
            : turn.status ? '刚才没能回复，稍后再试试吧。' : '刚刚断线了，咱们再试一次。';
        view.error.replaceChildren(message);
        if ([401, 403].includes(turn.status)) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chat-error-retry';
        button.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-redo-alt"/></svg>';
        button.append(turn.content ? '重新生成' : '重试');
        if (turn.retryAt > Date.now()) {
            button.disabled = true;
            const readyAt = new Date(turn.retryAt).toLocaleTimeString([], { hour12: false });
            message.textContent += ` ${readyAt} 后可重试。`;
            setTimeout(() => { button.disabled = false; }, turn.retryAt - Date.now());
        }
        button.onclick = () => {
            if (this.isStreaming || !this.turns.includes(turn)) return;
            this.follow = turn === this.turns.at(-1);
            this.run(turn, view);
        };
        view.error.append(button);
    }

    scrollToBottom() {
        if (this.follow) this.chatBox.scrollTop = this.chatBox.scrollHeight;
    }

    // One connection orders writes and New Chat's deletion in transaction creation order.
    async restoreHistory(session) {
        try {
            this.db = await new Promise((resolve, reject) => {
                const request = indexedDB.open('polly_chat', 1);
                const timeout = setTimeout(() => reject(new Error('History open timed out')), 4000);
                request.onupgradeneeded = () => request.result.createObjectStore('history');
                request.onsuccess = () => {
                    clearTimeout(timeout);
                    resolve(request.result);
                };
                request.onerror = () => {
                    clearTimeout(timeout);
                    reject(request.error);
                };
            });
            if (this.conversationId !== session) {
                this.clearHistory();
                return;
            }
            const saved = await new Promise((resolve, reject) => {
                const request = this.db.transaction('history').objectStore('history').get('current');
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            if (this.conversationId !== session) return;
            let data = saved || JSON.parse(localStorage.getItem('polly_chat_history'));
            if ((data?.time && Date.now() - data.time > this.EXPIRE_MS) ||
                (data?.session && data.session !== session)) {
                this.clearHistory();
                data = null;
            }
            const turns = data?.turns || this.legacyTurns(data?.messages || []);
            const checkpoint = JSON.parse(sessionStorage.getItem('polly_pending'));
            if (checkpoint?.session === session && Date.now() - checkpoint.time < this.EXPIRE_MS) {
                const index = turns.findIndex(turn => turn.id === checkpoint.turn.id);
                if (index === -1) turns.push(checkpoint.turn);
                else turns[index] = checkpoint.turn;
            }
            if (checkpoint) sessionStorage.removeItem('polly_pending');
            if (!turns.length) return;
            const fragment = document.createDocumentFragment();
            for (const turn of turns) {
                if (!['completed', 'failed', 'interrupted'].includes(turn.state)) turn.state = 'interrupted';
                const view = this.appendTurn(turn, fragment);
                this.renderAnswer(turn, view);
                this.updateProgress({ turn, view }, true);
                if (turn.state !== 'completed') this.showError(turn, view);
            }
            this.turns.unshift(...turns);
            this.chatBox.prepend(fragment);
            this.follow = true;
            this.scrollToBottom();
            if (!saved || checkpoint) this.saveHistory(undefined, !saved);
        } catch (error) {
            this.storageError(error);
        }
    }

    legacyTurns(messages) {
        const turns = [];
        for (const message of messages) {
            if (message.role === 'user') {
                turns.push({ id: crypto.randomUUID(), user: message.content, content: '', state: 'interrupted', attempts: 1 });
            } else if (turns.length && message.content) {
                Object.assign(turns.at(-1), { content: message.content, trace: message.trace, state: 'completed' });
            }
        }
        return turns;
    }

    scheduleSave() {
        if (!this.saveTimer) this.saveTimer = setTimeout(() => this.saveHistory(), 200);
    }

    saveHistory(turn = this.active?.turn, migrating = false) {
        clearTimeout(this.saveTimer);
        this.saveTimer = null;
        if (!this.db) return;
        try {
            const tx = this.db.transaction('history', 'readwrite');
            this.saving = turn;
            this.lastWrite = tx;
            tx.objectStore('history').put({
                session: this.conversationId, turns: this.turns.slice(-this.MAX_TURNS), time: Date.now()
            }, 'current');
            tx.onabort = () => this.storageError(tx.error);
            tx.oncomplete = () => {
                if (tx === this.lastWrite) this.saving = null;
                if (migrating) this.removeLegacy();
            };
        } catch (error) {
            this.storageError(error);
        }
    }

    clearHistory() {
        try {
            if (this.db) {
                const tx = this.db.transaction('history', 'readwrite');
                tx.objectStore('history').delete('current');
                tx.onabort = () => this.storageError(tx.error);
            }
            this.removeLegacy();
        } catch (error) {
            this.storageError(error);
        }
    }

    removeLegacy() {
        try {
            localStorage.removeItem('polly_chat_history');
        } catch (error) {
            this.storageError(error);
        }
    }

    storageError(error) {
        console.warn('Polly Chat: history unavailable', error);
        this.notice.textContent = '本地存储不可用，刷新后可能无法恢复对话。';
    }

    newChat() {
        if (this.active) {
            clearTimeout(this.active.progressTimer);
            this.active.controller.abort();
            this.active = null;
        }
        clearTimeout(this.saveTimer);
        this.saveTimer = null;
        this.saving = null;
        this.composing = false;
        this.conversationId = this.conversationKey(true);
        this.turns = [];
        this.clearHistory();
        this.chatBox.replaceChildren();
        this.pendingImages = [];
        this.processingImages = 0;
        this.showImagePreview();
        this.input.value = '';
        this.input.disabled = this.sendBtn.disabled = false;
        this.newChatBtn.style.display = 'none';
        this.container.classList.remove('expanded');
        this.chatBox.classList.remove('expanded');
        this.input.focus();
    }

    conversationKey(reset = false) {
        const id = crypto.randomUUID();
        try {
            const existing = !reset && localStorage.getItem('polly_conv_id');
            if (existing) return existing;
            localStorage.setItem('polly_conv_id', id);
        } catch (error) {
            this.storageError(error);
        }
        return id;
    }

    syncMessage(role, content, imageCount = 0, trace = null) {
        const metadata = this.turns.length === 1 && role === 'user' ? {
            ua: navigator.userAgent.slice(0, 200),
            lang: navigator.language,
            ref: document.referrer.slice(0, 200),
            page: location.pathname,
            screen: screen.width + 'x' + screen.height,
        } : undefined;
        fetch(`${this.apiUrl}/v1/conversations/log`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                conversation_id: this.conversationId, role, content, image_count: imageCount,
                has_image: imageCount > 0, metadata, trace
            })
        }).then(response => {
            if (!response.ok) console.warn('Polly Chat: log HTTP', response.status);
        }).catch(error => console.warn('Polly Chat: log unavailable', error));
    }
}

window.pollyChat = new PollyChat(window.POLLY_CHAT_CONFIG);
