importScripts('core.js');
onmessage = e => {
  const { a, h, cls, dist, p } = e.data;
  const out = Core.ray(h, dist, cls, p);
  postMessage({ a, out }, [out.buffer]);
};
