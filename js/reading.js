// Loaded only after an explicit Ask Polly action.
const api = 'https://chat.polly.wang/v1/';
const preview = ['localhost','127.0.0.1'].includes(location.hostname);
const blocks = 'p,h1,h2,h3,h4,h5,h6,pre,li,td,th,figcaption,dt,dd';
const icons = {
    reset:'M12 5H5v14h14v-7 M10 14l1-4 8-8 3 3-8 8z',
    expand:'M14 4h6v6 M20 4l-7 7 M10 20H4v-6 M4 20l7-7',
    shrink:'M20 10h-6V4 M14 10l7-7 M4 14h6v6 M10 14l-7 7',
    close:'M5 5l14 14 M19 5L5 19', send:'M12 20V4 M5 11l7-7 7 7',
    stop:'M6 6h12v12H6z', book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14'
};
const svg = key => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[key]+'"/></svg>';
const byId = id => document.getElementById(id);
function node(parent, tag, cls, text, click) {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    if (click) { el.type='button'; el.onclick=click; }
    parent.append(el);
    return el;
}
function loadScript(src) {
    return new Promise((resolve,reject)=>{
        const script=document.createElement('script');
        script.src=src;
        script.onload=resolve;
        script.onerror=reject;
        document.head.append(script);
    });
}
function renderAnswer(container,text) {
    if (!window.marked || !window.DOMPurify) {
        container.textContent=text;
        return;
    }
    container.classList.remove('stream');
    container.innerHTML=DOMPurify.sanitize(marked.parse(text),{
        ALLOWED_TAGS:['p','br','strong','b','em','i','a','blockquote','code','pre','ol','ul','li','h1','h2','h3','h4','table','thead','tbody','th','tr','td','hr','del'],
        ALLOWED_ATTR:['href'],ALLOW_DATA_ATTR:false
    });
    for (const a of container.querySelectorAll('a')) {
        if (!/^https?:$/.test(a.protocol)) a.removeAttribute('href');
        else if (a.hostname==='baoli.wang' && a.pathname===location.pathname && !a.hash)
            a.replaceWith(document.createTextNode(a.textContent));
        else { a.target='_blank'; a.rel='noopener noreferrer'; }
    }
}

// Match gen_blog_index.py against the actual rendered text, not the Markdown offsets.
export async function paragraphMap(body) {
    const counts=new Map(), byKey=new Map(), byNode=new Map(), paragraphs=new Map();
    const nodes=[], texts=[];
    for (const el of body.querySelectorAll(blocks)) {
        let text='';
        // A nested list belongs to its own entries, not the parent's lead-in.
        for (const child of el.childNodes) {
            if (child.matches?.(blocks+',div,ul,ol,blockquote,section,table,tr,hr,figure,details')) break;
            if (child.nodeType!==8 && !child.matches?.('script,style,svg,template,noscript')) text+=child.textContent;
        }
        if (text.trim()) { nodes.push(el); texts.push(text); }
    }
    const encoder=new TextEncoder();
    const keys=await Promise.all(texts.map(async text=>{
        const bytes=encoder.encode(text.replace(/\s+/g,''));
        const hash=await crypto.subtle.digest('SHA-256',bytes);
        return [...new Uint8Array(hash,0,8)].map(b=>b.toString(16).padStart(2,'0')).join('');
    }));
    let heading='开篇';
    nodes.forEach((el,i)=>{
        const key=keys[i], count=(counts.get(key)||0)+1;
        counts.set(key,count);
        const id=key+'-'+count;
        byKey.set(id,el);
        byNode.set(el,id);
        const text=texts[i].trim();
        if (/^H[1-6]$/.test(el.tagName)) heading=text.slice(0,120);
        paragraphs.set(id,{heading,text});
    });
    return {byKey,byNode,paragraphs};
}

// Keep the question's chapter and deliberate selection separate from model-only context.
function questionTrace(method,context,paragraphs) {
    const reading={method,heading:paragraphs.get(context.focus)?.heading};
    if (method==='explain' || method==='translate') reading.selection=context.selection.slice(0,1600);
    return {reading};
}

function answerTrace(turn,paragraphs) {
    const citations=[];
    for (const {id} of turn.citations) {
        const block=paragraphs.get(id);
        if (!block) continue;
        const {heading,text}=block;
        const excerpt=text.length>320?text.slice(0,319)+'…':text;
        citations.push({id,heading,excerpt});
        if (citations.length===3) break;
    }
    return {version:turn.version,citations};
}

// 给序号和极短的节名补一句原文。只使用本次实际引用的段落。
function citationExcerpt(heading,blocks,selection) {
    const ordinal=/^(?:第\s*)?[零〇一二三四五六七八九十百千两\d０-９]+(?:[.．-]\d+)*\s*[章节篇部卷、.．]?$/;
    if (heading.length>2 && !ordinal.test(heading)) return '';
    const passages=blocks.map(block=>block.text.replace(/\s+/g,' ').trim())
        .filter(text=>text && text!==heading);
    if (!passages.length) return '';
    const quote=selection?.replace(/\s+/g,' ').trim();
    const text=quote && quote.length>=6 && passages.some(p=>p.includes(quote)) ? quote : passages[0];
    const sentence=text.match(/^.*?[。！？!?](?:[」』”’）])?/u)?.[0] || text;
    const chars=Array.from(sentence);
    return chars.length>38 ? chars.slice(0,38).join('')+'…' : sentence;
}

// Preserve model order without adding filler.
function followupQuestions(turns) {
    const turn=turns.at(-1);
    if (!Array.isArray(turn?.followups) || turn.method==='translate') return [];
    const key=text=>text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
    const remaining=key(turn.question).replace(/(?:谢谢(?:你|啦|了|polly)?|多谢|thanks(?:alot)?|thankyou)$/u,'');
    if (!remaining || /^(?:好|好的|明白了|懂了|不用了|先这样|再见|gotit|bye)$/u.test(remaining)) return [];
    if (/^(?:(?:请|帮我|请帮我)?(?:翻译(?:一下|这|成|为|下|[:：\s]|$)|译成|译为|翻成)|(?:please )?translate\b)/i.test(turn.question.trim())) return [];

    const seen=new Set(turns.map(t=>key(t.question)));
    const generic=/^(?:(?:请|能否|能|可以)?举(?:一?个)?例子?吗?|还有别的解读吗|换个角度看呢|这段和全文有什么联系|哪一段最值得细读|开头和结尾有什么联系|canyougiveanexample|howelsecouldwereadthis)$/u;
    // Also screen old suggestions on restore. Never restrict what readers type.
    const worksheet=/中心思想|写作手法|表达效果|在文中(?:有何|起什么)作用|如何(?:体现主旨|呼应)|(?:呼应了哪|有什么象征意义)|能(?:放在一起|连起来)读吗/u;
    const questions=[];
    for (const text of turn.followups) {
        if (typeof text!=='string') continue;
        const id=key(text);
        if (!id || seen.has(id) || generic.test(id) || worksheet.test(id)) continue;
        seen.add(id);
        questions.push(text.trim());
        if (questions.length===2) break;
    }
    return questions;
}

async function stream(body,signal,receive) {
    const response=await fetch(api+'messages',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal
    });
    if (!response.ok) throw new Error(String(response.status));
    const reader=response.body.getReader(), decoder=new TextDecoder();
    let buffer='';
    try {
        while (true) {
            const {done,value}=await reader.read();
            if (done) throw new Error('incomplete');
            buffer+=decoder.decode(value,{stream:true});
            const lines=buffer.split('\n');
            buffer=lines.pop();
            for (const line of lines) {
                if (!line.startsWith('data:')) continue;
                const event=JSON.parse(line.slice(5));
                if (event.type==='error') throw new Error(String(event.error?.status || event.status));
                if (event.type==='message_stop') return;
                receive(event);
            }
        }
    } finally { reader.cancel().catch(()=>{}); }
}

export function init({slug,marked:markedUrl,purify}) {
    const body=byId('reading-body'), scroller=body.closest('.container > .content');
    const shell=scroller.parentElement, back=byId('reading-return');
    const start=byId('reading-start'), end=byId('reading-end');
    const mobile=matchMedia('(max-width:1000px)');
    const title=document.querySelector('.blog-post h1').textContent.trim();
    const store='polly.reading.v1:'+slug;
    const paragraphs=paragraphMap(body);
    const libraries=Promise.all([loadScript(markedUrl),loadScript(purify)]).catch(()=>{});
    const panel=document.createElement('aside');
    panel.id='reading-panel';
    panel.setAttribute('aria-label','Polly 随文伴读');
    panel.hidden=true;
    panel.innerHTML=`
      <button class="grip" type="button" aria-label="切换半屏与全屏"></button>
      <header>
        <svg class="polly-reader" viewBox="0 0 240 176" fill="none" aria-hidden="true"><use href="#polly-reader-art"/><use href="#polly-reader-eyes"/></svg>
        <div><strong>Polly</strong><small>随文伴读</small></div>
        <button type="button" aria-label="新对话" class="reset">${svg('reset')}</button>
        <button type="button" aria-label="展开全屏" class="expand">${svg('expand')}</button>
        <button type="button" aria-label="关闭伴读" class="close">${svg('close')}</button>
        <span role="tooltip" hidden></span>
      </header>
      <div class="thread" role="log" aria-label="伴读对话"></div>
      <footer>
        <div class="follow"></div>
        <form><textarea rows="1" maxlength="2000" placeholder="读到这儿，想聊点什么？" aria-label="向 Polly 提问"></textarea>
        <button type="submit" class="send" aria-label="发送">${svg('send')}</button></form>
      </footer>`;
    shell.append(panel);
    const q=sel=>panel.querySelector(sel);
    const thread=q('.thread'), field=q('textarea'), follow=q('.follow'), grip=q('.grip');
    // Reuse the accessible button name, including the current fullscreen action.
    const tip=q('[role="tooltip"]');
    let tipTimer;
    function hideTip() {
        clearTimeout(tipTimer);
        tipTimer=null;
        tip.hidden=true;
    }
    function showTip(button) {
        hideTip();
        if (button.disabled || panel.hidden) return;
        tip.textContent=button.getAttribute('aria-label');
        tip.hidden=false;
        const center=button.offsetLeft+button.offsetWidth/2;
        tip.style.left=Math.min(center-tip.offsetWidth/2,tip.parentElement.clientWidth-tip.offsetWidth-8)+'px';
        tip.style.top=button.offsetTop+button.offsetHeight+6+'px';
    }
    for (const button of panel.querySelectorAll('header button')) {
        function hoverTip(e) {
            if (e.pointerType==='touch' || button.disabled) return;
            hideTip();
            tipTimer=setTimeout(()=>showTip(button),300);
        }
        button.onpointerenter=hoverTip;
        // WebKit may only emit pointermove when the same button changes position.
        button.onpointermove=e=>{
            if (tip.hidden && !tipTimer) hoverTip(e);
        };
        button.onfocus=()=>{ if (button.matches(':focus-visible')) showTip(button); };
        button.onpointerleave=button.onblur=hideTip;
        button.addEventListener('click',hideTip);
    }
    window.addEventListener('resize',hideTip);
    let session=crypto.randomUUID(), turns=[], earlier='', running, origin, returnPoint, highlight;
    let refs, opening, pinned=true;
    const expire=24*3600*1000;
    try {
        const data=JSON.parse(localStorage.getItem(store));
        if (data && Date.now()-data.time<expire && Array.isArray(data.turns)) {
            turns=data.turns.slice(-8);
            session=data.session;
            earlier=data.earlier||'';
        } else localStorage.removeItem(store);
    } catch {}
    function save() {
        if (turns.length>8) {
            const old=turns.shift();
            const brief=old.answer.split(/[。！？\n]/)[0].slice(0,120);
            earlier=(earlier+'\n'+old.question.slice(0,90)+' → '+brief).slice(-1200);
        }
        try { localStorage.setItem(store,JSON.stringify({session,turns,earlier,time:Date.now()})); } catch {}
    }
    function log(role,content,trace) {
        const metadata={mode:'reading',page:location.pathname,article:title.slice(0,160),
            lang:navigator.language,ua:navigator.userAgent.slice(0,200),test:preview||undefined,
            screen:screen.width+'x'+screen.height};
        fetch(api+'conversations/log',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({conversation_id:session,role,content,metadata,trace})
        }).catch(()=>{});
    }

    // Resizing the column must not send the reader to a different paragraph.
    function anchor() {
        if (scroller.scrollTop<2) return {scroll:0};
        const y=Math.min(scroller.clientHeight*.28,200);
        const x=scroller.getBoundingClientRect().left+scroller.clientWidth/2;
        const el=document.elementFromPoint(x,y)?.closest('#reading-body > *, .cover-image, .post-meta, .blog-post h1');
        return {el,top:el?.getBoundingClientRect().top,scroll:scroller.scrollTop};
    }
    function restore(point) {
        if (point.el) scroller.scrollTop+=point.el.getBoundingClientRect().top-point.top;
        else scroller.scrollTop=point.scroll;
    }
    function full(on) {
        hideTip();
        panel.classList.toggle('full',on);
        q('.expand').innerHTML=svg(on?'shrink':'expand');
        q('.expand').setAttribute('aria-label',on?'退出全屏':'展开全屏');
        scroller.inert=on;
        byId('site-sidebar').inert=on;
        fit();
    }
    function toggle(open) {
        if (open===!panel.hidden) return;
        const point=anchor();
        if (!open) full(false);
        shell.classList.toggle('reading-open',open);
        panel.hidden=!open;
        for (const b of [start,end]) b.setAttribute('aria-expanded',String(open));
        restore(point);
        if (!open) origin?.focus?.({preventScroll:true});
        else fit();
    }
    function fit() {
        if (panel.hidden) return;
        const vv=window.visualViewport;
        const keyboard=mobile.matches && vv && vv.height<innerHeight-100 && vv.scale===1;
        panel.style.height=keyboard?Math.min(vv.height, panel.classList.contains('full')?vv.height:innerHeight*.65)+'px':'';
        panel.style.bottom=keyboard?Math.max(0,innerHeight-vv.height-vv.offsetTop)+'px':'';
        if (pinned) thread.scrollTop=thread.scrollHeight;
    }
    window.visualViewport?.addEventListener('resize',fit);
    window.visualViewport?.addEventListener('scroll',fit);
    q('.expand').onclick=()=>full(!panel.classList.contains('full'));
    q('.close').onclick=()=>toggle(false);
    document.addEventListener('keydown',e=>{
        if (e.key!=='Escape'||panel.hidden) return;
        if (!tip.hidden) { hideTip(); return; }
        if (panel.classList.contains('full')) full(false);
        else toggle(false);
    });
    let dragY;
    grip.onpointerdown=e=>{dragY=e.clientY;grip.setPointerCapture(e.pointerId);};
    grip.onpointerup=e=>{
        const dy=e.clientY-dragY;
        if (Math.abs(dy)<28) return;
        if (dy>0&&!panel.classList.contains('full')) toggle(false);
        else full(dy<0);
    };
    grip.onclick=e=>{if (!e.detail || Math.abs(e.clientY-dragY)<28) q('.expand').click();};
    function clearHits() {
        clearTimeout(highlight);
        body.querySelectorAll('.reading-hit').forEach(p=>p.classList.remove('reading-hit'));
    }
    function jump(elements) {
        clearHits();
        const wasFull=panel.classList.contains('full');
        full(false);
        if (!returnPoint) returnPoint={...anchor(),wasFull};
        if (mobile.matches) toggle(false);
        back.hidden=false;
        const el=elements[0];
        for (let p=el.parentElement;p && p!==body;p=p.parentElement) if (p.tagName==='DETAILS') p.open=true;
        scroller.scrollTop+=el.getBoundingClientRect().top-scroller.clientHeight*.27;
        elements.forEach(p=>p.classList.add('reading-hit'));
        highlight=setTimeout(clearHits,3800);
        back.focus({preventScroll:true});
    }
    back.onclick=()=>{
        clearHits();
        back.hidden=true;
        toggle(true);
        restore(returnPoint);
        if (returnPoint.wasFull) full(true);
        returnPoint=null;
        q('.close').focus({preventScroll:true});
    };
    function capture(chosen) {
        const raw=chosen?.node;
        const selected=(raw?.nodeType===1?raw:raw?.parentElement)?.closest(blocks);
        const bottom=mobile.matches && !panel.hidden && !panel.classList.contains('full') ?
            panel.getBoundingClientRect().top : scroller.clientHeight;
        const visible=[];
        for (const [id,el] of refs.byKey) {
            const r=el.getBoundingClientRect();
            if (r.height && r.bottom>0 && r.top<bottom) visible.push({id,distance:Math.abs((r.top+r.bottom-bottom)/2)});
        }
        const ids=visible.sort((a,b)=>a.distance-b.distance).slice(0,5).map(v=>v.id);
        return {focus:refs.byNode.get(selected)||ids[0],visible:ids,selection:chosen?.text||''};
    }
    function activity(busy) {
        const submit=q('.send');
        submit.innerHTML=svg(busy?'stop':'send');
        submit.setAttribute('aria-label',busy?'停止生成':'发送');
        q('.reset').disabled=busy;
        q('.thread').setAttribute('aria-busy',String(busy));
        byId('reading-tools').querySelectorAll('button').forEach(b=>b.disabled=busy);
        if (busy) follow.replaceChildren();
    }
    function suggestions() {
        follow.replaceChildren();
        for (const question of followupQuestions(turns))
            node(follow,'button','',question,()=>ask(question,'followup'));
        field.placeholder=turns.length?'接着聊…':'读到这儿，想聊点什么？';
    }
    function turnView(turn) {
        const row=node(thread,'section','turn','');
        const mine=node(row,'div','question','');
        if (turn.context.selection) node(mine,'blockquote','',turn.context.selection);
        mine.append(turn.question);
        return {row,answer:node(row,'div','answer stream','')};
    }
    function complete(turn,{row,answer}) {
        renderAnswer(answer,turn.answer);
        const groups=new Map();
        for (const {id} of turn.citations||[]) {
            if (!refs.byKey.has(id)) continue;
            const {heading}=refs.paragraphs.get(id);
            if (!groups.has(heading)) groups.set(heading,[]);
            groups.get(heading).push(id);
        }
        if (groups.size) {
            const sources=node(row,'div','citations','');
            sources.setAttribute('role','group');
            sources.setAttribute('aria-label','原文出处');
            const label=node(sources,'div','cite-label','原文出处');
            label.insertAdjacentHTML('afterbegin',svg('book'));
            for (const [heading,ids] of groups) {
                const excerpt=citationExcerpt(heading,ids.map(id=>refs.paragraphs.get(id)),turn.context.selection);
                const btn=node(sources,'button','cite','',()=>jump(ids.map(id=>refs.byKey.get(id))));
                if (excerpt) node(btn,'span','cite-section',heading);
                node(btn,'span','cite-text',excerpt||heading);
                if (excerpt) btn.setAttribute('aria-label',heading+'，'+excerpt);
            }
        }
        if (turn.citations?.length && !groups.size) node(row,'div','notice','原文已更新，引用位置已变更。');
    }
    function draw() {
        thread.replaceChildren();
        if (!turns.length) {
            const intro=node(thread,'div','intro','');
            node(intro,'strong','',title);
            node(intro,'p','','哪句话让你停了一下？可以选中它聊聊，或者让我翻译。');
            for (const [method,question] of [
                ['summary','一分钟读懂这篇文章'],
                ['critique','这件事还能换个角度看吗？'],
                ['related','这事你还在哪篇里聊过？']
            ]) node(intro,'button','',question,()=>ask(question,method));
        } else for (const turn of turns) complete(turn,turnView(turn));
        suggestions();
        pinned=true;
        fit();
    }
    q('.reset').onclick=()=>{
        if (running) return;
        turns=[]; earlier=''; session=crypto.randomUUID();
        try { localStorage.removeItem(store); } catch {}
        field.value='';field.style.height='';
        draw();
    };
    function messages(turn) {
        const history=[];
        for (const t of turns) {
            const quote=t.context.selection;
            history.push({role:'user',content:(quote?'选区：'+quote+'\n':'')+t.question},
                {role:'assistant',content:t.answer.slice(0,4000)});
        }
        history.push({role:'user',content:turn.question});
        return history;
    }
    thread.onscroll=()=>{ pinned=thread.scrollHeight-thread.scrollTop-thread.clientHeight<52; };
    async function ask(question,method='manual',context=capture()) {
        if (running || !question) return;
        thread.querySelector('.intro')?.remove();
        const turn={question,method,context,answer:'',citations:[],followups:[]};
        const view=turnView(turn);
        const abort=new AbortController();
        const timeout=setTimeout(()=>abort.abort('timeout'),98000);
        running=abort; pinned=true; activity(true);
        const status=node(view.row,'div','notice','正在读这篇文章…');
        const trace={events:[]}, started=Date.now();
        const action=['summary','translate','explain'].includes(method)?method:'ask';
        const reading={...context,action,earlier,previous:turns.map(t=>t.citations[0]?.id||t.context.focus)};
        const payload={slug,intent:'reading',reading,messages:messages(turn),stream:true};
        fit();
        log('user',question,questionTrace(method,context,refs.paragraphs));
        try {
            const receive=event=>{
                if (event.phase==='tool_result') {
                    trace.events.push(event);
                    if (!turn.answer) status.textContent=event.tool==='search_blog'?'正在对照相关博文…':'正在整理回答…';
                }
                if (event.type==='content_block_delta' && event.delta?.text) {
                    if (!turn.answer) trace.elapsed_ms=Date.now()-started;
                    status.hidden=true;
                    turn.answer+=event.delta.text;
                    view.answer.textContent=turn.answer;
                    if (pinned) thread.scrollTop=thread.scrollHeight;
                }
                if (event.type==='reading_meta') {
                    turn.citations=event.citations;
                    turn.followups=event.followups;
                    turn.version=event.version;
                }
            };
            const adapter=preview && (await import('./reading-preview.js')).previewStream(payload,refs,receive);
            await stream(payload,abort.signal,adapter?adapter.receive:receive);
            if (adapter) adapter.finish();
            if (!turn.answer.trim()) throw new Error('empty');
            status.remove();
            turns.push(turn);
            save(); complete(turn,view);
            trace.total_ms=Date.now()-started;
            trace.reading=answerTrace(turn,refs.paragraphs);
            // The log endpoint discards the whole trace above 50,000 characters.
            while (trace.events.length && JSON.stringify(trace).length>50000) trace.events.pop();
            log('assistant',turn.answer,trace);
        } catch(error) {
            status.hidden=false;
            status.textContent=({
                '404':'暂时找不到这篇公开博文。','409':'选区与当前发布的正文不一致，请刷新后重新选择。',
                '429':'问得有点快，稍等一会儿再试。'
            })[error.message] || (abort.signal.reason==='stop'?'已停止生成。':'这次没有答完，请再试一次。');
            node(view.row,'button','retry','重试',()=>{
                if (running) return;
                view.row.remove();ask(question,method,context);
            });
        } finally {
            clearTimeout(timeout); running=null; activity(false); suggestions();fit();
        }
    }
    q('form').onsubmit=e=>{
        e.preventDefault();
        if (running) return running.abort('stop');
        const text=field.value.trim();
        if (!text) return;
        field.value='';field.style.height='';
        ask(text);
    };
    field.oninput=()=>{field.style.height='auto';field.style.height=field.scrollHeight+'px';};
    field.onkeydown=e=>{
        if (e.key==='Enter'&&!e.shiftKey&&!e.isComposing) {
            e.preventDefault();
            if (!running) q('form').requestSubmit();
        }
    };
    opening=Promise.all([paragraphs,libraries]).then(([map])=>{refs=map;draw();});
    return async chosen=>{
        await opening;
        if (panel.hidden) origin=document.activeElement;
        toggle(true);
        if (chosen) ask(chosen.action==='translate'?'翻译这段话':'这里是什么意思？',chosen.action,capture(chosen));
        else if (!mobile.matches) field.focus({preventScroll:true});
        else q('.close').focus({preventScroll:true});
    };
}
