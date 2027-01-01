// Polly Chat — one persisted turn per question, one active request per conversation.
class PollyChat {
    constructor(options = {}) {
        this.apiUrl = options.apiUrl || 'https://chat.polly.wang';
        this.MAX_IMAGES = 4;
        this.MAX_TURNS = 25;
        this.EXPIRE_MS = 24 * 60 * 60 * 1000;
        this.turns = [];
        this.recentGestures = [];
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
        this.zh = /^zh/i.test(navigator.language);
        this.attach = document.getElementById('attach-image');
        this.restoreStatus = document.getElementById('resume-chat');
        this.recentBtn = this.container.querySelector('.chat-toolbar [data-action=recent]');
        this.exploration = {seen: [], count: 0, next: 'recent'};
        this.conversationId = this.conversationKey();
        this.bindEvents();
        this.setupWelcome();
        this.localPreview = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
        this.measure = options.measureLocal || !this.localPreview;
        this.metric('home');
        this.historyReady = this.restoreHistory(this.conversationId);

        const pending = this.input.form.dataset.pending;
        if (pending) {
            delete this.input.form.dataset.pending;
            this.input.readOnly = false;
            this.notice.textContent = '';
        }
        const {pendingFiles = [], pendingAction} = this.input.form;
        delete this.input.form.pendingFiles;
        delete this.input.form.pendingAction;
        if (pendingFiles.length) {
            Promise.all(pendingFiles.map(file => this.processImage(file))).then(() => {
                if (pending && this.pendingImages.length) this.send();
            });
        } else if (pending) this.send();
        else if (pendingAction) this.shortcut(pendingAction);
    }

    get isStreaming() {
        return !!this.active;
    }

    t(zh, en) { return this.zh ? zh : en; }

    metric(event, ms) {
        if (!this.measure) return;
        fetch(this.apiUrl + '/v1/chat-metrics', {
            method: 'POST', keepalive: true, headers: {'Content-Type':'application/json'},
            body: JSON.stringify({event, ms})
        }).catch(() => {});
    }

    recentChoice() {
        const {count, next, archiveStart = count} = this.exploration;
        if (next === 'done') return [this.t('都聊过了', 'All caught up'), ''];
        if (next === 'archive') {
            const archive = this.t([
                ['翻翻以前', '翻翻以前的文章吧，挑一篇没聊过的。'],
                ['再翻一篇', '往期还有什么值得一读？'],
                ['换个故事', '再来一个不同的老故事吧。'],
            ], [
                ['Older posts', 'Pick an older post we haven’t covered yet.'],
                ['One more', 'What else is worth revisiting?'],
                ['Another story', 'Tell me a different story from the archives.'],
            ]);
            return archive[(count - archiveStart) % archive.length];
        }
        if (!count) return this.t(
            ['看看近况', '最近在忙什么？聊聊你新写的文章吧。'],
            ['Recent posts', 'What have you been writing about lately?']);
        const more = this.t([
            ['还有呢？', '还有呢？'],
            ['换个话题', '换个话题吧，最近还写了什么？'],
            ['来点有趣的', '挑个有趣的小故事讲讲吧。'],
            ['再聊一篇', '再聊一篇我们没聊过的吧。'],
            ['换个方向', '换个方向，有没有别的故事？'],
            ['还写了啥', '还有什么新鲜事？'],
            ['再来一个', '再挑一个小细节讲讲。'],
            ['接着逛逛', '继续翻翻最近的文章吧。'],
        ], [
            ['What else?', 'What else have you written lately?'],
            ['New topic', 'Let’s try a different topic.'],
            ['Surprise me', 'Tell me an interesting story.'],
            ['One more', 'Pick one more post we haven’t talked about.'],
            ['Mix it up', 'Anything on a different subject?'],
            ['More posts', 'What else is new?'],
            ['Another one', 'Tell me about another detail.'],
            ['Keep going', 'Let’s keep exploring your recent posts.'],
        ]);
        return more[(count - 1) % more.length];
    }

    updateRecentButton() {
        this.recentBtn.textContent = this.recentChoice()[0];
        this.recentBtn.disabled = this.isStreaming || this.exploration.next === 'done';
    }

    rememberStory(turn) {
        if (turn.state !== 'completed') return;
        const state = this.exploration;
        const result = turn.trace?.events?.find(e => e.phase === 'tool_result' && e.explore);
        // A list of search hits is not reading history. Include only citations and selected stories.
        const seen = new Set(state.seen);
        for (const match of turn.content.matchAll(/https:\/\/baoli\.wang\/([\w.-]+)\/?/g)) seen.add(match[1]);
        if (turn.intent === 'article' && turn.slug) seen.add(turn.slug);
        if (turn.intent === 'recent') {
            if (result?.articles?.length) seen.add(result.articles[0].slug);
            if (result?.explore.next === 'archive' && state.next !== 'archive') state.archiveStart = state.count + 1;
            state.next = result?.explore.next || 'recent';
            state.count++;
        }
        state.seen = [...seen];
    }

    shortcut({action, slug, title, message, section, hook}) {
        if (this.active || this.processingImages || this.composing) return;
        if (this.input.value.trim() || this.pendingImages.length) {
            this.notice.textContent = this.t('草稿还在，请先发送或清空。', 'Send or clear your draft first.');
            this.input.focus();
            return;
        }
        const prompts = {
            about: this.t('认识一下，你是谁呀？','Who are you?'),
            recent: this.recentChoice()[1],
            casual: this.t('随便聊聊吧','Let’s chat!'),
            article: message || this.t('《' + title + '》', '“' + title + '” ') +
                (hook && hook !== title ? hook : this.t('这篇讲了什么？','What is this about?')),
        };
        if (action === 'search') {
            this.metric('chip_search');
            this.finding = true;
            this.input.placeholder = this.t('输入关键词，比如「观潮胜率」', 'Try “CopilotX”');
            this.notice.textContent = this.t('正在找文章模式，清空后点空白处退出。', 'Clear the field and tap outside to exit search.');
            this.input.focus();
            return;
        }
        if (!Object.hasOwn(prompts, action)) return;
        this.metric(message ? 'followup' : 'chip_' + action);
        this.input.value = prompts[action];
        this.send(action, slug, section);
    }

    resetSearch() {
        this.finding = false;
        this.input.placeholder = this.defaultPlaceholder;
        this.notice.textContent = '';
    }

    bindEvents() {
        this.defaultPlaceholder = this.input.placeholder;
        this.input.addEventListener('blur', () => {
            if (this.finding && !this.input.value.trim()) this.resetSearch();
        });
        this.input.addEventListener('keydown', event => {
            if (this.finding && event.key === 'Escape') this.resetSearch();
        });
        this.container.addEventListener('click', event => {
            const link = event.target.closest('a');
            if (link && (link.closest('.latest-chat') || link.origin === 'https://baoli.wang')) {
                if (link.closest('.latest-chat')) this.metric('latest_read');
                else {
                    const reply = link.closest('.assistant-block');
                    if (reply && !reply.dataset.clicked) {
                        this.metric('article_click');
                        reply.dataset.clicked = 'true';
                    }
                }
            }
        });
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
    }

    setupWelcome() {
        const subtitle = document.getElementById('welcome-subtitle');
        const hour = new Date().getHours();
        const greeting = hour < 5 || hour >= 22 ? this.t('夜深了，我还在。🌙','Night owl mode, online 🌙')
            : hour < 12 ? this.t('早呀，今天想聊点什么？☕','Good morning, what’s on your mind? ☕')
            : hour < 14 ? this.t('午休时间，聊点轻松的？🍜','Lunch break, let’s chat 🍜')
            : hour < 18 ? this.t('我是 Polly 的数字分身，随时在线 ☕', "Polly’s digital twin, always online ☕")
            : this.t('忙完啦？坐下来聊聊吧。🌆','After hours, time to unwind 🌆');
        subtitle.textContent = greeting;
        subtitle.classList.add('ready');
        document.getElementById('welcome-chips').classList.add('ready');
    }

    async processImage(file) {
        if (file.size > 10 * 1024 * 1024) return alert(this.t('图片不能超过 10 MB', 'Image too large (max 10MB)'));
        if (this.pendingImages.length + this.processingImages >= this.MAX_IMAGES) {
            return alert(this.t('最多添加 4 张图片', 'Up to 4 images allowed'));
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
                alert(this.t('图片处理失败','Failed to process image'));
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

    send(action, slug, section) {
        const text = this.input.value.trim();
        const images = this.pendingImages;
        if (this.composing || this.isStreaming || this.processingImages || (!text && !images.length)) return;
        const user = images.length ? [...images] : text;
        if (images.length && text) user.push({ type: 'text', text });
        this.input.value = '';
        this.pendingImages = [];
        this.showImagePreview();
        const intent = action || (this.finding ? 'search' : undefined);
        this.resetSearch();
        const turn = { id: crypto.randomUUID(), user, content: '', attempts: 0, intent, slug, section };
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
        this.restoreStatus.hidden = true;
        this.recentBtn.disabled = this.attach.disabled = true;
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
                if (this.turns.length === 1) this.metric('first_turn');
                if (this.turns.length === 2) this.metric('second_turn');
                const images = Array.isArray(turn.user) ? turn.user.filter(part => part.type === 'image').length : 0;
                const text = images ? turn.user.find(part => part.type === 'text')?.text : turn.user;
                this.syncMessage('user', text || `[${images} image${images > 1 ? 's' : ''}]`, images);
            }
            turn.attempts++;
            this.saveHistory(turn);
            const body = JSON.stringify({
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                intent: turn.intent, slug: turn.slug, section: turn.section,
                explored: turn.intent === 'recent' ? this.exploration.seen : undefined,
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
            this.rememberStory(turn);
            turn.trace.total_ms = Date.now() - run.started;
            this.syncMessage('assistant', turn.content, 0, turn.trace);
            this.metric('answer', turn.trace.elapsed_ms);
            if (turn === this.turns[0] && !turn.counted) {
                this.metric('first_success');
                turn.counted = true;
            }
            this.suggestions(turn, view);
            if (!view.sources.hidden || view.answer.querySelector('a[href^="https://baoli.wang/"]')) {
                this.metric('article_shown');
            }
        } catch (error) {
            if (this.active !== run) return;
            this.metric('failed');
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
                this.attach.disabled = false;
                this.updateRecentButton();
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
                    if (data.phase === 'tool_result' && data.tool === 'search_blog') {
                        this.metric(!data.ok ? 'search_error' : data.count ? 'search_hit' : 'search_empty');
                    }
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
            <svg class="chat-avatar" role="img" aria-label="Polly" viewBox="38 4 164 160">
                <use href="#polly-reader-art"></use>
                <use href="#polly-reader-eyes"></use>
            </svg>
            <div class="assistant-block">
                <div class="trace-stack">
                    <button type="button" class="trace-summary" aria-expanded="false">
                        <span class="trace-dots" aria-hidden="true"><i></i><i></i><i></i></span>
                        <span class="trace-summary-text" role="status"></span>
                    </button>
                    <div class="trace-details" hidden></div>
                </div>
                <div class="chat-bubble polly chat-answer" hidden></div>
                <div class="chat-sources" hidden></div>
                <div class="chat-followups" hidden></div>
                <div class="chat-error" role="alert"></div>
            </div>`;
        const view = {
            stack: reply.querySelector('.trace-stack'),
            button: reply.querySelector('.trace-summary'),
            label: reply.querySelector('.trace-summary-text'),
            details: reply.querySelector('.trace-details'),
            answer: reply.querySelector('.chat-answer'),
            sources: reply.querySelector('.chat-sources'),
            followups: reply.querySelector('.chat-followups'),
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

    suggestions(turn, view) {
        const articles = new Map();
        const steps = this.toolSteps(turn.trace?.events || []).filter(step => step.ok && step.count);
        for (const step of steps.sort((a,b) => Number(b.tool === 'get_article') - Number(a.tool === 'get_article'))) {
            for (const item of step.articles || [step]) {
                if (item.title && /^https:\/\/baoli\.wang\/[^/]/.test(item.url) && !articles.has(item.url)) {
                    articles.set(item.url, item);
                }
            }
        }
        if (!articles.size) return;
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
        const count = document.createElement('span');
        count.textContent = articles.size;
        summary.append(this.t('相关文章', 'Related posts'), count);
        details.append(summary);
        details.open = turn.intent === 'search';
        for (const post of articles.values()) {
            const link = document.createElement('a');
            link.href = post.url;
            link.target = '_blank';
            link.rel = 'noopener';
            link.innerHTML = `
                <svg class="source-doc" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6ZM14 2v6h6M8 12h8M8 16h6"/>
                </svg>
                <span></span>
                <svg class="source-arrow" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M5 19 19 5M6 5h13v13"/>
                </svg>`;
            link.querySelector('span').textContent = post.title;
            details.append(link);
        }
        view.sources.replaceChildren(details);
        view.sources.hidden = false;
        const [first, second] = articles.values();
        const ask = (post, label, message, section) => {
            if (!post?.slug) return;
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.title = post.title;
            button.dataset.action = 'article';
            button.dataset.slug = post.slug;
            button.dataset.message = message;
            if (section) button.dataset.section = section;
            view.followups.append(button);
            view.followups.hidden = false;
        };
        const read = steps.some(step => step.tool === 'get_article');
        const singleStory = turn.intent === 'recent' && !second;
        const label = read ? this.t('后来怎么样了？', 'How did it turn out?') : this.t('展开讲讲第一篇', 'Explore the first post');
        const topic = first.headings?.find(h => h !== turn.section && h.length >= 3 && h.length <= 16
            && !/[<>{}\[\]*`]/.test(h) && (this.zh || !/[\u3400-\u9fff]/.test(h)));
        if (topic) {
            ask(first, this.t('聊聊「' + topic + '」', 'More on ' + topic),
                this.t('展开讲讲《' + first.title + '》里「' + topic + '」这一节。', 'Tell me more about “' + topic + '” in “' + first.title + '”.'), topic);
        } else if (singleStory) {
            ask(first, this.t('展开讲讲', 'Tell me more'), this.t('展开讲讲《' + first.title + '》吧。', 'Tell me more about “' + first.title + '”.'));
        } else {
            ask(first, label, this.t('《' + first.title + '》' + label, label + ' — “' + first.title + '”'));
        }
        if (second) ask(second, this.t('再聊聊另一篇', 'Another post'), this.t('再聊聊《' + second.title + '》', 'Tell me about “' + second.title + '”'));
        else ask(first, this.t('举个例子', 'An example?'), this.t('能用《' + first.title + '》里的例子说说吗？', 'Give me an example from “' + first.title + '”'));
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

    pickGesture(choices) {
        // Prefer wording absent from the last eight gestures. If a small pool
        // is exhausted, reuse its least recently seen entry.
        const fresh = choices.filter(text => !this.recentGestures.includes(text));
        const text = fresh.length ? fresh[Math.floor(Math.random() * fresh.length)]
            : this.recentGestures.find(item => choices.includes(item));
        this.recentGestures = this.recentGestures.filter(previous => previous !== text);
        this.recentGestures.push(text);
        if (this.recentGestures.length > 8) this.recentGestures.shift();
        return text;
    }

    openingGesture(turn, roll = Math.random()) {
        // Dots are a quiet visual state, not a line of dialogue.
        if (roll < .50) return null;
        const text = typeof turn.user === 'string' ? turn.user.trim() : '';
        const image = Array.isArray(turn.user) && turn.user.some(item => item.type === 'image');
        const greeting = /^(你好呀?|嗨|哈[啰喽]|在吗|早安?|晚安|hi|hello|hey)[～~!！?？。\s]*$/i.test(text);
        const about = turn.intent === 'about' || /你是谁|介绍一下自己|who are you/i.test(text);
        const recent = turn.intent === 'recent' || /最近|近况|lately|what.s new/i.test(text);
        const casual = turn.intent === 'casual' || /随便聊|聊点什么|讲个笑话|just chat/i.test(text);
        if (roll >= .95) return this.pickGesture(this.t(['唔…', '嗯…'], ['Hmm…', 'Ah…']));
        if (roll >= .80) {
            if (image) return this.pickGesture(this.t(['凑近瞧瞧…', '眯起眼睛看看…'], ['Leaning in…', 'Taking a closer look…']));
            if (greeting) return this.pickGesture(this.t(['挥挥手…', '探个头…'], ['Waving hello…', 'Peeking in…']));
            if (casual) return this.pickGesture(this.t(['挠挠头…', '托着下巴…', '往椅背上一靠…'], ['Chin in hand…', 'Leaning back…']));
            return this.pickGesture(this.t(['托腮想了想…', '停笔想想…', '歪头想了想…'], ['Pausing a moment…', 'Chin in hand…', 'Tilting my head…']));
        }
        if (image) return this.pickGesture(this.t(['让我瞧瞧…', '仔细看看这张图…', '看看细节…'], ['Let me see…', 'Looking at the details…']));
        if (greeting) return this.pickGesture(this.t(['在呢…', '嗨～', '来啦…'], ['Hey there…', 'Hi…', 'I’m here…']));
        if (about) return this.pickGesture(this.t(['从哪儿说起呢…', '说起我呀…', '让我挑个开头…'], ['Where to start…', 'A little about me…']));
        if (recent) return this.pickGesture(this.t(['最近嘛…', '让我捋捋…', '这阵子啊…'], ['Lately…', 'Let me think back…']));
        if (casual) return this.pickGesture(this.t(['聊点什么好呢…', '想到个话题…', '容我开个头…'], ['What shall we talk about…', 'Where shall we start…']));
        if (text.length > 80 || /为什么|怎么实现|原理|比较|\b(why|compare|explain)\b/i.test(text)) {
            return this.pickGesture(this.t(['让我理理思路…', '从哪一步讲起呢…', '我想想怎么讲清楚…'], ['Let me break it down…', 'Where to begin…']));
        }
        return this.pickGesture(this.t(
            ['让我想想…', '我琢磨一下…', '稍等一下…', '我想想看…', '容我想一秒…'],
            ['Let me think…', 'One moment…', 'Give me a second…', 'Thinking it through…']
        ));
    }

    gesture(run, phase, zh, en) {
        // A burst of status events for one action should never reshuffle the label.
        if (run.phase !== phase) {
            run.phase = phase;
            run.gesture = phase === 'opening' ? this.openingGesture(run.turn) : this.pickGesture(this.t(zh, en));
        }
        return run.gesture;
    }

    waitingLabel(run, steps, current) {
        const last = steps.at(-1);
        const thinking = run.turn.trace.events.at(-1)?.phase === 'thinking';
        const action = current || (last?.ok && last.count > 0 && !thinking && last);
        if (action?.tool === 'get_article') {
            return this.gesture(run, 'read', ['让我再读一遍…', '仔细瞧瞧这篇…', '翻开看看…'],
                ['Reading through it…', 'Taking a closer look…']);
        }
        if (action) {
            return this.gesture(run, 'search', ['翻翻我的博客…', '我去博客里找找…', '翻翻以前写的东西…'],
                ['Looking through my posts…', 'Checking my blog…']);
        }
        const remaining = run.started + 8000 - Date.now();
        if (remaining <= 0) return this.gesture(run, 'long',
            ['还在琢磨…', '容我再想一会儿…', '还在想怎么说…'], ['Still thinking…', 'Give me a moment…']);
        run.progressTimer = setTimeout(() => this.updateProgress(run, true), remaining);
        if (!steps.length) return this.gesture(run, 'opening');
        if (last.ok && last.count > 0 && last.tool !== 'get_article') {
            return this.gesture(run, 'found', ['找到了，让我看看…', '翻到了，再瞧瞧…'], ['Found something…', 'Looking over the results…']);
        }
        return this.gesture(run, 'compose', ['捋一捋思路…', '我想想怎么说…'], ['Putting it together…', 'Thinking it over…']);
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
            label = this.t('刚才断了一下，正在重试…','Connection lost. Retrying…');
        } else if (live && (!answering || current)) {
            label = this.waitingLabel(run, steps, current);
        } else {
            const secs = Math.max(1, Math.round(elapsed / 1000));
            label = answering && elapsed != null ? this.t(`想了 ${secs} 秒`, `Thought for ${secs}s`) : this.t('查看刚才的过程','Show steps');
            if (articles.size) label += this.t(` · 翻了 ${articles.size} 篇文章`, ` · ${articles.size} post${articles.size > 1 ? 's' : ''}`);
            if (failures) label += this.t(steps.some(step => step.ok) ? ' · 部分查阅失败' : ' · 查阅失败',' · Lookup failed');
        }
        view.button.classList.toggle('typing', label === null);
        if (label === null) label = this.t('正在思考', 'Thinking');
        if (view.label.textContent !== label) view.label.textContent = label;
        const rows = steps.map(step => {
            const row = document.createElement('div');
            row.className = 'trace-step';
            const failed = step.finished && !step.ok;
            const reading = step.tool === 'get_article';
            const read = reading && step.ok && step.count !== 0;
            const archive = step.explore?.archive;
            const article = step.title ? `《${step.title}》` : '文章';
            const title = reading ? `${read ? '重读了' : '翻看'}${article}`
                : archive ? '翻翻往期文章' : step.tool === 'get_recent_posts' ? '看看最近写的文章'
                : step.ok ? '翻了翻博客' : '翻博客';
            const canLink = read && /^https:\/\/baoli\.wang\/[^/]/.test(step.url);
            const name = document.createElement(canLink ? 'a' : 'span');
            if (canLink) {
                name.href = step.url;
                name.target = '_blank';
                name.rel = 'noopener';
            }
            name.textContent = this.t(title, reading ? (step.title || 'Read article')
                : archive ? 'Older posts' : step.tool === 'get_recent_posts' ? 'Recent posts' : 'Blog search');
            const result = document.createElement('span');
            result.textContent = !step.finished ? (live && turn.state !== 'retrying' ? '…' : '未完成')
                : failed ? '查阅失败' : read ? '' : !step.count ? '没找到' : `找到 ${step.count} 篇`;
            if (!this.zh) result.textContent = !step.finished ? (live ? '…' : 'Incomplete')
                : failed ? 'Unavailable' : read ? '' : !step.count ? 'No match' : `${step.count} found`;
            if (read && step.partial) result.textContent = this.t('部分内容','Excerpt');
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
        if (!this.zh) message.textContent = turn.content ? 'Interrupted. Your partial reply is saved.'
            : turn.status === 429 ? 'Too many requests. Please wait.'
            : [401,403].includes(turn.status) ? 'Chat unavailable.' : 'Connection interrupted. Please try again.';
        view.error.replaceChildren(message);
        if ([401, 403].includes(turn.status)) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chat-error-retry';
        button.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-redo-alt"/></svg>';
        button.append(turn.content ? this.t('重新生成','Regenerate') : this.t('重试','Retry'));
        if (turn.retryAt > Date.now()) {
            button.disabled = true;
            const readyAt = new Date(turn.retryAt).toLocaleTimeString([], { hour12: false });
            message.textContent += this.t(` ${readyAt} 后可重试。`, ` Try after ${readyAt}.`);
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
                else this.suggestions(turn, view);
            }
            this.restoreStatus.hidden = !!this.turns.length || turns.at(-1).state !== 'completed';
            if (Array.isArray(data?.exploration?.seen)) this.exploration = data.exploration;
            else turns.forEach(turn => this.rememberStory(turn));
            this.turns.unshift(...turns);
            this.updateRecentButton();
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
                session: this.conversationId, turns: this.turns.slice(-this.MAX_TURNS),
                exploration: this.exploration, time: Date.now()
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
        this.notice.textContent = this.t('本地存储不可用，刷新后可能无法恢复对话。','Local history unavailable. Reloading may lose your messages.');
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
        this.input.value = '';
        this.processingImages = 0;
        this.showImagePreview();
        this.input.disabled = this.sendBtn.disabled = false;
        this.attach.disabled = false;
        this.exploration = {seen: [], count: 0, next: 'recent'};
        this.updateRecentButton();
        this.restoreStatus.hidden = true;
        this.resetSearch();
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
            test: this.localPreview || undefined,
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
