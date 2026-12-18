// Turns replay frames into JPEGs away from the page, so ball tracking keeps
// its frame rate. Frames are handled one at a time, in the order they came.

let canvas = null;
let ctx = null;
let chain = Promise.resolve();

self.onmessage = (e) => {
  const { id, bitmap, quality } = e.data;
  chain = chain.then(async () => {
    try {
      const { width: w, height: h } = bitmap;
      if (!canvas || canvas.width !== w || canvas.height !== h) {
        canvas = new OffscreenCanvas(w, h);
        ctx = canvas.getContext('2d');
      }
      ctx.drawImage(bitmap, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      self.postMessage({ id, blob });
    } catch (err) {
      self.postMessage({ id, error: String((err && err.message) || err) });
    } finally {
      bitmap.close();
    }
  });
};
