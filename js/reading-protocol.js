const clean = (s, max) => typeof s === 'string' ? s.trim().slice(0, max) : '';
const list = v => Array.isArray(v) ? v : [];

// A delimiter can straddle SSE deltas. Never flash model metadata in the text stream.
export function readingStream(write) {
  const marker = '<polly-meta>';
  let pending = '', tail = null;
  return {
    push(text) {
      if (tail !== null) { tail=(tail+text).slice(0,4096); return; }
      pending += text;
      const i = pending.indexOf(marker);
      if (i !== -1) {
        tail = pending.slice(i+marker.length, i+marker.length+4096);
        pending = pending.slice(0,i);
      }
      let keep = 0;
      if (tail === null) for (let n=1;n<marker.length;n++) {
        if (pending.endsWith(marker.slice(0,n))) keep=n;
      }
      if (pending.length>keep) write(pending.slice(0,pending.length-keep));
      pending = pending.slice(pending.length-keep);
    },
    finish() {
      if (pending) write(pending);
      let meta;
      try { meta=JSON.parse(tail?.split('</polly-meta>')[0].trim()); } catch {}
      return {
        citations:[...new Set(list(meta?.citations))].filter(s=>typeof s==='string' && s.length<=120).slice(0,3),
        followups:[...new Set(list(meta?.followups).map(x=>clean(x,80)).filter(Boolean))].slice(0,2),
      };
    }
  };
}
