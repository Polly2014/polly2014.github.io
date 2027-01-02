// Zola preview only. Before the Worker rollout v4 knows articles, but not paragraph IDs.
// Ask for short quotations, then resolve only unambiguous exact matches on this page.
import {readingStream} from './reading-protocol.js';

const normalize = text => text.replace(/[\s`*_]/g,'');
export function previewStream(payload, refs, receive) {
    const {selection,focus}=payload.reading;
    const current=refs.byKey.get(focus);
    const headings=document.querySelectorAll('#reading-body :is(h1,h2,h3,h4,h5,h6)');
    function heading(el) {
        return [...headings].reverse().find(h=>h===el || h.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING)?.textContent;
    }
    const section=current && heading(current);
    payload.intent='article';
    const last=payload.messages.at(-1);
    // v5 reads the original question instead; never persist preview instructions as chat history.
    payload.reading.previewQuestion=last.content;
    last.content+='\n\n【伴读预览】用博主的第一人称和读者聊聊，结合文章直接简短回应。没有公开的后续就坦白说不知道。'+
        '读者只是在说自己的经历时，像朋友一样用一两句话关心对方，不把话题拉回文章，不追问隐私，出处和推荐都留空。'+
        (section?'当前章节：'+section+'。':'')+(selection?'选中文字：'+selection+'。':'')+
        '想想读者当面还想问博主什么。用读者的口吻，顺着具体的人、事或实践取舍给出 0–2 条简短追问。避免阅读理解题，不打听隐私，翻译、致谢或没有合适的问题时留空。最后单独一行按此格式给出原文依据和追问，摘录连续的原文短句，不超过40字，没有依据用空数组，不加代码围栏：\n'+
        '<polly-meta>{"citations":["原文短句"],"followups":[]}</polly-meta>';
    const parser=readingStream(text=>receive({type:'content_block_delta',delta:{text}}));
    let native=false;
    return {
        receive(event) {
            if (event.type==='content_block_delta' && event.delta?.text) parser.push(event.delta.text);
            else {
                if (event.type==='reading_meta') native=true;
                receive(event);
            }
        },
        finish() {
            const result=parser.finish();
            if (native) return;
            const citations=[];
            for (const quote of result.citations) {
                const needle=normalize(quote);
                if (needle.length<5) continue;
                const matches=[...refs.byKey].filter(([,el])=>normalize(el.textContent).includes(needle));
                if (matches.length!==1) continue;
                const [id,el]=matches[0];
                citations.push({id,heading:heading(el)||'查看原文'});
            }
            if (!citations.length && selection && current && normalize(current.textContent).includes(normalize(selection)))
                citations.push({id:focus,heading:'查看所选原文'});
            receive({type:'reading_meta',citations,followups:result.followups});
        }
    };
}
