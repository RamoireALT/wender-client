'use strict';

/**
 * A small software renderer for a Minecraft skin on a canvas: the real body
 * boxes, the real texture layout, flat-shaded and slowly turning. No images
 * or libraries involved, and no game files are touched.
 *
 * Usage:
 *   const view = WenderSkinView.create(canvas);
 *   view.setSkin(img);   // an HTMLImageElement holding a 64x32 or 64x64 skin
 *   view.clear();
 */
(function () {
  // Boxes in skin pixels, standing on the ground (y grows upwards, the model
  // is 32 px tall). `uv` is the top-left corner of the box's unwrapped texture.
  const PARTS = [
    { name: 'head', w: 8, h: 8, d: 8, x: 0, y: 24, uv: [0, 0] },
    { name: 'body', w: 8, h: 12, d: 4, x: 0, y: 12, uv: [16, 16] },
    { name: 'armR', w: 4, h: 12, d: 4, x: 6, y: 12, uv: [40, 16] },
    { name: 'armL', w: 4, h: 12, d: 4, x: -6, y: 12, uv: [32, 48], slimSource: [32, 48] },
    { name: 'legR', w: 4, h: 12, d: 4, x: 2, y: 0, uv: [0, 16] },
    { name: 'legL', w: 4, h: 12, d: 4, x: -2, y: 0, uv: [16, 48] },
  ];

  const FACE_SHADE = { top: 0.94, front: 1, side: 0.82, back: 0.74, bottom: 0.6 };

  /** A shade as a multiply colour, never darker than a readable floor. */
  function shadeFill(shade) {
    const v = Math.max(0.62, Math.min(1, shade));
    const c = Math.round(v * 255);
    return `rgb(${c}, ${c}, ${c})`;
  }

  const rad = (deg) => (deg * Math.PI) / 180;

  /** The six faces of a box, as polygons in model space (y up). */
  function boxFaces(part) {
    const { w, h, d, x, y } = part;
    const hx = w / 2;
    const hz = d / 2;
    const x0 = x - hx;
    const x1 = x + hx;
    const y0 = y;
    const y1 = y + h;
    const z0 = -hz;
    const z1 = hz;
    return [
      // Corners run counter-clockwise seen from outside the box, and every
      // polygon starts at the top-left of its texture rectangle: that is what
      // lets the culling test and the texture mapping both work.
      // front (+z): looking at it from +z, the left edge is -x
      { key: 'front', axis: 'front', pts: [[x1, y1, z1], [x0, y1, z1], [x0, y0, z1], [x1, y0, z1]] },
      // back (-z): seen from -z, the left edge is +x
      { key: 'back', axis: 'back', pts: [[x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]] },
      // right (+x): seen from +x, the left edge is -z
      { key: 'right', axis: 'side', pts: [[x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [x1, y0, z0]] },
      // left (-x): seen from -x, the left edge is +z
      { key: 'left', axis: 'side', pts: [[x0, y1, z1], [x0, y1, z0], [x0, y0, z0], [x0, y0, z1]] },
      // top (+y), seen from above with the front (+z) towards the viewer
      { key: 'top', axis: 'top', pts: [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]] },
      // bottom (-y), seen from below
      { key: 'bottom', axis: 'bottom', pts: [[x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [x0, y0, z0]] },
    ];
  }

  /**
   * Which rectangle of the skin texture a face uses. The layout is the one
   * Minecraft itself uses: around the box, d wide strips for the sides and
   * w by h for front and back.
   */
  function faceRects(part, faces) {
    const [u, v] = part.uv;
    const { w, h, d } = part;
    const rects = {
      top: [u + d, v, w, d],
      bottom: [u + d + w, v, w, d],
      right: [u, v + d, d, h],
      front: [u + d, v + d, w, h],
      left: [u + d + w, v + d, d, h],
      back: [u + d + w + d, v + d, w, h],
    };
    for (const face of faces) face.rect = rects[face.key];
    return faces;
  }

  function create(canvas) {
    const ctx = canvas.getContext('2d');
    const buffer = document.createElement('canvas');
    buffer.width = canvas.width;
    buffer.height = canvas.height;
    const bctx = buffer.getContext('2d');

    let skinCanvas = null; // the skin, drawn into an offscreen canvas
    let skinSize = 0;
    let slim = false;
    let angle = 22;
    let raf = 0;
    let last = 0;
    let visible = false;
    let dragging = false;
    let hovering = false;
    let dragX = 0;

    const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function prepareSkin(img) {
      const source = document.createElement('canvas');
      source.width = img.naturalWidth || img.width;
      source.height = img.naturalHeight || img.height;
      const sctx = source.getContext('2d');
      sctx.imageSmoothingEnabled = false;
      sctx.drawImage(img, 0, 0);
      skinCanvas = source;
      skinSize = source.width;
      // A 64x32 skin has no second layer and no arms/legs copy; 64x64 is the
      // modern layout. Anything else is drawn as 64x64.
      slim = source.width === 64 && source.height >= 64 ? detectSlim(sctx) : false;
    }

    /**
     * A slim (Alex) skin leaves its arm columns transparent where a classic
     * (Steve) skin has pixels, so a few transparent samples tell them apart.
     */
    function detectSlim(sctx) {
      try {
        const data = sctx.getImageData(46, 20, 2, 10).data;
        let clear = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] < 8) clear += 1;
        return clear > 14;
      } catch {
        return false;
      }
    }

    /** The slim left arm is stored in the modern copy at 32,52. */
    function partFor(part) {
      if (part.name === 'armL' && slim) return { ...part, w: 3, x: -5.5, uv: [32, 52] };
      return part;
    }

    function draw() {
      const W = canvas.width;
      const H = canvas.height;
      const cssW = canvas.clientWidth || W;
      const cssH = canvas.clientHeight || H;
      // the model is 32 px tall and ~20 px wide; leave a margin around it
      const scale = Math.min(W / 26, H / 40);

      bctx.clearRect(0, 0, W, H);

      const cx = W / 2;
      const cy = H * 0.54;
      const cos = Math.cos(rad(angle));
      const sin = Math.sin(rad(angle));

      const project = (p) => {
        const x = p[0] * cos + p[2] * sin;
        const z = -p[0] * sin + p[2] * cos;
        // a touch of perspective: nearer things a little larger
        const depth = 1 + z * 0.006;
        return {
          x: cx + x * scale * depth,
          y: cy - (p[1] - 16) * scale * depth,
          z,
        };
      };

      const queue = [];
    for (const base of PARTS) {
      const part = partFor(base);
      const faces = faceRects(part, boxFaces(part));
      for (const face of faces) {
        const projected = face.pts.map(project);
        // back-face culling: a face turned away cannot be seen, so drawing it
        // only makes the outline of the boxes visible through the model
        const area =
          (projected[1].x - projected[0].x) * (projected[2].y - projected[0].y) -
          (projected[2].x - projected[0].x) * (projected[1].y - projected[0].y);
        if (area <= 0) continue;
        queue.push({
          part,
          face,
          pts: projected,
          depth: projected.reduce((sum, p) => sum + p.z, 0) / projected.length,
          shade: FACE_SHADE[face.axis] ?? 0.8,
        });
      }
    }
    queue.sort((a, b) => a.depth - b.depth);

    for (const item of queue) {
      drawFace(item, skinCanvas);
    }

    // a soft contact shadow on the floor
    bctx.save();
    bctx.globalAlpha = 0.32;
    bctx.fillStyle = '#05030a';
    bctx.beginPath();
    bctx.ellipse(cx, cy + 16 * scale + 4, 8 * scale, 2.2 * scale, 0, 0, Math.PI * 2);
    bctx.fill();
    bctx.restore();

      ctx.clearRect(0, 0, W, H);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(buffer, 0, 0, W, H, 0, 0, cssW, cssH);
    }

    /**
     * Paint one face: its pixels from the skin texture, clipped to the
     * polygon, plus a flat shade so the boxes read as solid.
     */
    function drawFace(item, source) {
      const { pts, shade, face } = item;
      bctx.save();
      bctx.beginPath();
      bctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) bctx.lineTo(pts[i].x, pts[i].y);
      bctx.closePath();
      bctx.clip();

      if (source && face.rect) {
        const [u, v, w, h] = face.rect;
        const tw = source.width / 64; // texture pixels per skin pixel
        const th = source.height >= 64 ? source.height / 64 : source.height / 32;

        // Map the face's texture rectangle onto the polygon: the rectangle's
        // top-left lands on pts[0], its width runs to pts[1], its height to
        // pts[3]. This is an affine transform, so the pixels follow the face.
        const p0 = pts[0];
        const p1 = pts[1];
        const p3 = pts[3];
        const a = (p1.x - p0.x) / (w * tw);
        const b = (p1.y - p0.y) / (w * tw);
        const c = (p3.x - p0.x) / (h * th);
        const d = (p3.y - p0.y) / (h * th);
        const e = p0.x - a * u * tw - c * v * th;
        const f = p0.y - b * u * tw - d * v * th;
        bctx.setTransform(a, b, c, d, e, f);
        bctx.imageSmoothingEnabled = false;
        bctx.drawImage(source, 0, 0);
        bctx.setTransform(1, 0, 0, 1, 0, 0);
      } else {
        bctx.fillStyle = '#8b5cf6';
        bctx.fillRect(0, 0, canvas.width, canvas.height);
      }

      // Depth: multiply the face by its shade. A wash of dark paint would
      // flatten a dark skin into a black blob, so the texture keeps its own
      // colours and only the sides and back read as turned away.
      bctx.globalCompositeOperation = 'multiply';
      bctx.fillStyle = shadeFill(shade);
      bctx.fillRect(0, 0, canvas.width, canvas.height);
      bctx.globalCompositeOperation = 'source-over';
      bctx.restore();
    }

    function tick(now) {
      if (!visible) return;
      const delta = last ? Math.min(now - last, 64) : 16;
      last = now;
      // turn on its own only when the pointer is not resting on the model
      if (!prefersReduced && !hovering) angle = (angle + delta * 0.02) % 360;
      draw();
      raf = requestAnimationFrame(tick);
    }

    // Let the mouse turn the model: drag left/right to spin, and the angle
    // stays where it is left. Moving the pointer over it pauses the idle turn.

    canvas.addEventListener('pointerenter', () => { hovering = true; });
    canvas.addEventListener('pointerleave', () => {
      hovering = false;
      dragging = false;
      canvas.classList.remove('grabbing');
      last = 0;
    });
    canvas.addEventListener('pointerdown', (event) => {
      dragging = true;
      dragX = event.clientX;
      canvas.classList.add('grabbing');
      if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointerup', () => {
      dragging = false;
      canvas.classList.remove('grabbing');
      // the pointer is still resting on the model: keep the angle it was
      // dragged to instead of snapping back into the idle turn
      if (hovering) return;
      last = 0;
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const dx = event.clientX - dragX;
      dragX = event.clientX;
      angle = (angle + dx * 0.7 + 360) % 360;
      if (prefersReduced) draw();
    });
    // a plain canvas cannot take keyboard focus; the drag is a bonus only

    function start() {
      if (visible) return;
      visible = true;
      last = 0;
      raf = requestAnimationFrame(tick);
    }

    function stop() {
      visible = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }

    function setSkin(img) {
      prepareSkin(img);
      if (prefersReduced) draw();
    }

    function clear() {
      skinCanvas = null;
      bctx.clearRect(0, 0, buffer.width, buffer.height);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    function redraw() {
      if (skinCanvas) draw();
    }

    return { setSkin, clear, start, stop, redraw };
  }

  window.WenderSkinView = { create };
})();
