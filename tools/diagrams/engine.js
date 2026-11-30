// Deterministic timeline renderer: every element is a pure function of time t,
// so render.mjs can capture identical frames on every run.
(function () {
  const params = new URLSearchParams(location.search);
  const LANG = params.get('lang') === 'en' ? 'en' : 'zh';
  document.documentElement.lang = LANG;
  const L = (zh, en) => (LANG === 'en' ? en : zh);

  const C = {
    user: { c: '#2563eb', tint: '#eaf1ff' },
    agent: { c: '#7c3aed', tint: '#f2ecff' },
    platform: { c: '#0d9488', tint: '#e3f6f3' },
    runtime: { c: '#d97706', tint: '#fff4e0' },
    ext: { c: '#475569', tint: '#eef2f6' },
    ok: { c: '#16a34a', tint: '#e8f7ee' },
    bad: { c: '#dc2626', tint: '#fdecec' },
    line: { c: '#94a3b8', tint: '#f1f5f9' },
  };

  function hexA(hex, a) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((x) => x + x).join('') : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  const col = (k) => (typeof k === 'string' ? C[k] || { c: k, tint: hexA(k, 0.12) } : k);

  const ICONS = {
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6.5 6.5-6.5s6.5 2.9 6.5 6.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 13.8c2.1.8 3.5 3 3.5 5.7"/>',
    bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
    code: '<path d="M8 6l-6 6 6 6M16 6l6 6-6 6"/>',
    chat: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.5h5"/>',
    terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 15h4"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    box: '<path d="M12 3l9 5v8l-9 5-9-5V8z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
    layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
    git: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-6 3-11 5.5"/>',
    flask: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3"/><path d="M7.5 15h9"/>',
    rocket: '<path d="M5 15c-1 1-2 5-2 5s4-1 5-2"/><path d="M9 15l-3-3c1-4 5-9 12-9 0 7-5 11-9 12z"/><circle cx="14.5" cy="9.5" r="1.5"/>',
    cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
    route: '<path d="M4 7h13l-3-3M20 17H7l3 3"/>',
    database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
    cloud: '<path d="M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19.5 10 4 4 0 0 1 18 18z"/>',
    gauge: '<path d="M4 18a8 8 0 1 1 16 0"/><path d="M12 18l4-6"/>',
    coins: '<ellipse cx="9" cy="7" rx="6" ry="3"/><path d="M3 7v4c0 1.7 2.7 3 6 3s6-1.3 6-3V7"/><path d="M9 14v3c0 1.7 2.7 3 6 3s6-1.3 6-3v-4c0-1.7-2.7-3-6-3"/>',
    activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
    server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    idcard: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="12" r="2.5"/><path d="M14 10h4M14 14h4"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    pointer: '<path d="M4 12h14M13 6l6 6-6 6"/>',
    receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
    sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
  };
  const icon = (name, size = 20, sw = 1.9) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;

  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const appear = (t, at, dur = 0.45) => (at == null ? 1 : ease(clamp((t - at) / dur)));
  const fadeOut = (t, until, dur = 0.35) => (until == null ? 1 : 1 - appear(t, until, dur));
  const vis = (t, at, until, dur = 0.45) => appear(t, at, dur) * fadeOut(t, until);
  const latest = (states, t) => {
    let s = null;
    for (const x of states || []) if (t >= x.at) s = x;
    return s;
  };
  const highlightLevel = (ranges, t) => {
    let h = 0;
    for (const [a, b] of ranges || []) h = Math.max(h, vis(t, a, b, 0.3));
    return h;
  };

  const NS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, parent, attrs = {}) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    parent.appendChild(e);
    return e;
  }
  function div(cls, parent, html) {
    const d = document.createElement('div');
    if (cls) d.className = cls;
    if (html != null) d.innerHTML = html;
    parent.appendChild(d);
    return d;
  }
  function place(d, r) {
    d.style.left = `${r.x}px`;
    d.style.top = `${r.y}px`;
    if (r.w != null) d.style.width = `${r.w}px`;
    if (r.h != null) d.style.height = `${r.h}px`;
  }

  function roundedPath(pts, r = 12) {
    let d = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[i + 1];
      const d1 = Math.hypot(x1 - x0, y1 - y0);
      const d2 = Math.hypot(x2 - x1, y2 - y1);
      const rr = Math.min(r, d1 / 2, d2 / 2);
      const ax = x1 - ((x1 - x0) / d1) * rr;
      const ay = y1 - ((y1 - y0) / d1) * rr;
      const bx = x1 + ((x2 - x1) / d2) * rr;
      const by = y1 + ((y2 - y1) / d2) * rr;
      d += ` L${ax},${ay} Q${x1},${y1} ${bx},${by}`;
    }
    const last = pts[pts.length - 1];
    return `${d} L${last[0]},${last[1]}`;
  }
  function curvePath([[x0, y0], [x1, y1]], vertical) {
    if (vertical) {
      const dy = (y1 - y0) / 2;
      return `M${x0},${y0} C${x0},${y0 + dy} ${x1},${y1 - dy} ${x1},${y1}`;
    }
    const dx = (x1 - x0) / 2;
    return `M${x0},${y0} C${x0 + dx},${y0} ${x1 - dx},${y1} ${x1},${y1}`;
  }

  const MARKS = {
    ok: (c) => `<span class="mk" style="color:${c || C.ok.c}">${icon('check', 15, 2.6)}</span>`,
    bad: (c) => `<span class="mk" style="color:${c || C.bad.c}">${icon('x', 14, 2.6)}</span>`,
    dot: (c) => `<span class="mk"><span style="width:7px;height:7px;border-radius:9px;background:${c || '#94a3b8'}"></span></span>`,
    arrow: (c) => `<span class="mk" style="color:${c || '#94a3b8'}">${icon('pointer', 14, 2.2)}</span>`,
  };

  let scene;
  const updaters = [];

  function mount() {
    scene = window.__sceneFactory({ L, C, LANG });
    const stage = document.getElementById('stage');

    div('header', stage, `<div class="title">${scene.title}</div><div class="subtitle">${scene.subtitle || ''}</div>`);
    div('brand', stage, `<span class="mark">${icon('layers', 14, 2.2)}</span>Agent Platform`);
    div(
      'footer',
      stage,
      `<span>github.com/liozzazhang/agent-platform</span><span>${L('设计草案 · 欢迎讨论', 'Design draft · feedback welcome')}</span>`,
    );

    const bandLayer = div('layer', stage);
    const back = svgEl('svg', stage, { class: 'layer', width: 1200, height: 675 });
    const cardLayer = div('layer', stage);
    const front = svgEl('svg', stage, { class: 'layer', width: 1200, height: 675 });
    const tagLayer = div('layer', stage);
    const defs = svgEl('defs', front);

    for (const b of scene.bands || []) {
      const k = col(b.color);
      const d = div('band', bandLayer, `<div class="lbl" style="color:${k.c}">${b.label}</div>`);
      place(d, b);
      d.style.background = hexA(k.c, 0.055);
      d.style.border = `1px solid ${hexA(k.c, 0.22)}`;
      updaters.push((t) => {
        const o = vis(t, b.at, b.until, 0.6);
        d.style.opacity = o;
      });
    }

    const edgeMap = {};
    for (const e of scene.edges || []) {
      const k = col(e.color || 'line');
      const dAttr = e.d || (e.curve ? curvePath(e.points, e.vertical) : roundedPath(e.points, e.r));
      const p = svgEl('path', back, {
        d: dAttr,
        fill: 'none',
        stroke: k.c,
        'stroke-width': e.width || 2,
        'stroke-linecap': 'round',
      });
      const len = p.getTotalLength();
      const end = p.getPointAtLength(len);
      const prev = p.getPointAtLength(Math.max(0, len - 4));
      const ang = (Math.atan2(end.y - prev.y, end.x - prev.x) * 180) / Math.PI;
      const arrow =
        e.arrow === false
          ? null
          : svgEl('path', back, {
              d: 'M1,0 L-8,-4.6 L-8,4.6 Z',
              fill: k.c,
              transform: `translate(${end.x},${end.y}) rotate(${ang})`,
            });
      let label = null;
      if (e.label) {
        label = div('txtel', cardLayer, e.label.text);
        Object.assign(label.style, {
          left: `${e.label.x}px`,
          top: `${e.label.y}px`,
          transform: 'translate(-50%,-50%)',
          fontSize: '11px',
          fontWeight: 650,
          color: e.label.color ? col(e.label.color).c : '#475569',
          background: '#fff',
          padding: '2px 7px',
          borderRadius: '999px',
          border: '1px solid #e2e8f0',
        });
      }
      edgeMap[e.id] = { path: p, len };
      updaters.push((t) => {
        const st = latest(e.states, t) || {};
        const color = col(st.color || e.color || 'line').c;
        p.setAttribute('stroke', color);
        p.setAttribute('stroke-width', st.width || e.width || 2);
        if (arrow) arrow.setAttribute('fill', color);
        const out = fadeOut(t, e.until);
        let prog;
        if (e.dashed) {
          prog = appear(t, e.at, 0.4);
          p.setAttribute('stroke-dasharray', '5 6');
          p.style.opacity = prog * out;
        } else {
          prog = ease(clamp((t - (e.at ?? 0)) / (e.dur || 0.6)));
          p.setAttribute('stroke-dasharray', `${len} ${len}`);
          p.setAttribute('stroke-dashoffset', `${len * (1 - prog)}`);
          p.style.opacity = (prog > 0 ? 1 : 0) * out;
        }
        if (arrow) arrow.style.opacity = clamp((prog - 0.85) / 0.15) * out;
        if (label) label.style.opacity = vis(t, e.label.at ?? (e.at ?? 0) + 0.4, e.until);
      });
    }

    for (const pk of scene.packets || []) {
      const k = col(pk.color || 'user');
      const r = pk.r || 5;
      const g = svgEl('g', back);
      svgEl('circle', g, { r: r + 6, fill: k.c, opacity: 0.2 });
      svgEl('circle', g, { r, fill: k.c, stroke: '#fff', 'stroke-width': 2 });
      let tag = null;
      if (pk.tag) {
        tag = div('txtel', tagLayer, pk.tag);
        Object.assign(tag.style, {
          fontSize: '11px',
          fontWeight: 700,
          color: '#fff',
          background: k.c,
          padding: '2px 7px',
          borderRadius: '999px',
          transform: 'translate(-50%,-140%)',
        });
      }
      updaters.push((t) => {
        const E = edgeMap[pk.on];
        const x = (t - pk.at) / pk.dur;
        if (!E || x < 0 || x > 1) {
          g.style.opacity = 0;
          if (tag) tag.style.opacity = 0;
          return;
        }
        const e = ease(x);
        const pt = E.path.getPointAtLength(E.len * (pk.reverse ? 1 - e : e));
        g.setAttribute('transform', `translate(${pt.x},${pt.y})`);
        const o = Math.min(1, x / 0.12, (1 - x) / 0.12);
        g.style.opacity = o;
        if (tag) {
          tag.style.left = `${pt.x}px`;
          tag.style.top = `${pt.y}px`;
          tag.style.opacity = o;
        }
      });
    }

    for (const n of scene.nodes || []) {
      const k = col(n.color || 'ext');
      const d = div('card' + (n.center ? ' center' : ''), cardLayer);
      place(d, n);
      d.innerHTML = `${n.icon ? `<div class="icon" style="background:${k.tint};color:${k.c}">${icon(n.icon, 19)}</div>` : ''}<div class="txt"><div class="t"></div><div class="s"></div></div>`;
      const tEl = d.querySelector('.t');
      const sEl = d.querySelector('.s');
      const badge = div('badge', d);
      updaters.push((t) => {
        const o = vis(t, n.at, n.until);
        d.style.opacity = o;
        d.style.transform = `translateY(${(1 - o) * 10}px) scale(${0.97 + 0.03 * o})`;
        const st = latest(n.states, t) || {};
        const title = st.title ?? n.title ?? '';
        const sub = st.sub ?? n.sub ?? '';
        if (tEl.innerHTML !== title) tEl.innerHTML = title;
        if (sEl.innerHTML !== sub) sEl.innerHTML = sub;
        sEl.style.display = sub ? '' : 'none';
        const h = highlightLevel(n.highlight, t);
        const hk = col(n.hlColor || n.color || 'ext');
        const borderColor = st.border ? col(st.border).c : '#e5e7eb';
        if (h > 0) {
          const pulse = 0.8 + 0.2 * Math.sin(t * 7);
          d.style.boxShadow = `0 0 0 ${1.5 + 2.5 * h}px ${hexA(hk.c, 0.32 * h * pulse)}, 0 10px 26px ${hexA(hk.c, 0.18 * h)}`;
          d.style.borderColor = hexA(hk.c, 0.4 + 0.5 * h);
        } else {
          d.style.boxShadow = '';
          d.style.borderColor = borderColor;
        }
        if (st.bg) d.style.background = st.bg;
        else d.style.background = '#fff';
        const b = latest(n.badges, t);
        if (b && (b.until == null || t < b.until + 0.35)) {
          const bo = vis(t, b.at, b.until, 0.3);
          const bc = b.type === 'bad' ? C.bad.c : b.type === 'ok' ? C.ok.c : col(b.color || n.color || 'ext').c;
          badge.style.background = bc;
          const inner = b.type === 'ok' ? icon('check', 12, 3) : b.type === 'bad' ? icon('x', 11, 3) : b.text;
          if (badge.dataset.key !== `${b.at}`) {
            badge.innerHTML = inner;
            badge.dataset.key = `${b.at}`;
          }
          badge.style.opacity = bo;
          badge.style.transform = `scale(${0.5 + 0.5 * bo})`;
        } else {
          badge.style.opacity = 0;
        }
      });
    }

    for (const P of scene.panels || []) {
      const k = col(P.color || 'ext');
      const d = div('panel' + (P.variant === 'code' ? ' code' : ''), cardLayer);
      place(d, P);
      if (P.title) {
        const hc = P.variant === 'code' ? '#93c5fd' : k.c;
        div('ph', d, `<span style="color:${hc};display:flex">${P.icon ? icon(P.icon, 16) : ''}</span><span style="color:${hc}">${P.title}</span>`);
      }
      const lineEls = (P.lines || []).map((ln) => {
        let node;
        if (ln.bubble) {
          node = div(`bubble ${ln.bubble}`, d);
        } else {
          node = div(`ln${ln.mono ? ' mono' : ''}${ln.strike ? ' strike' : ''}`, d);
        }
        const mark = ln.kind ? MARKS[ln.kind](ln.markColor && col(ln.markColor).c) : '';
        const chips = (ln.chips || [])
          .map((c) => {
            const ck = col(c.color || 'ext');
            return `<span class="chip" style="background:${ck.tint};color:${ck.c}">${c.text}</span>`;
          })
          .join('');
        const right = ln.right ? `<span class="rt${ln.rightMono ? ' mono' : ''}">${ln.right}</span>` : '';
        if (ln.bubble) {
          node.innerHTML = `<span class="lt"></span>${chips ? `<div style="margin-top:6px">${chips}</div>` : ''}`;
        } else {
          node.innerHTML = `${mark}<span class="lt"></span>${chips}${right}`;
        }
        const lt = node.querySelector('.lt');
        lt.innerHTML = ln.text || '';
        if (ln.color) lt.style.color = col(ln.color).c;
        if (ln.bold) lt.style.fontWeight = 700;
        if (ln.size) node.style.fontSize = `${ln.size}px`;
        if (ln.indent) node.style.paddingLeft = `${ln.indent}px`;
        if (ln.gap) node.style.marginTop = `${ln.gap}px`;
        return { ln, node, lt };
      });
      updaters.push((t) => {
        const o = vis(t, P.at, P.until);
        d.style.opacity = o;
        d.style.transform = `translateY(${(1 - o) * 10}px)`;
        const h = highlightLevel(P.highlight, t);
        d.style.boxShadow = h > 0 ? `0 0 0 ${1.5 + 2.5 * h}px ${hexA(k.c, 0.3 * h)}, 0 10px 26px ${hexA(k.c, 0.16 * h)}` : '';
        for (const { ln, node, lt } of lineEls) {
          const lo = vis(t, ln.at ?? P.at, ln.until, 0.35);
          node.style.opacity = lo;
          node.style.transform = `translateY(${(1 - lo) * 6}px)`;
          if (ln.type) {
            const plain = ln.text;
            const n = Math.floor(clamp((t - ln.at) / (ln.typeDur || 1.6)) * plain.length);
            const s = plain.slice(0, n);
            if (lt.textContent !== s) lt.textContent = s;
          }
        }
      });
    }

    for (const T of scene.texts || []) {
      const d = div('txtel', cardLayer);
      Object.assign(d.style, {
        left: `${T.x}px`,
        top: `${T.y}px`,
        fontSize: `${T.size || 13}px`,
        fontWeight: T.weight || 500,
        color: T.color ? col(T.color).c : '#334155',
        transform: T.align === 'center' ? 'translateX(-50%)' : T.align === 'right' ? 'translateX(-100%)' : '',
      });
      if (T.mono) d.style.fontFamily = '"SF Mono", Menlo, monospace';
      updaters.push((t) => {
        const st = latest(T.states, t) || {};
        const text = st.text ?? T.text;
        if (d.innerHTML !== text) d.innerHTML = text;
        if (st.color) d.style.color = col(st.color).c;
        d.style.opacity = vis(t, T.at, T.until);
      });
    }

    (scene.venns || []).forEach((V, vi) => {
      const g = svgEl('g', front);
      const circles = V.circles.map((c, ci) => {
        const k = col(c.color);
        const clip = svgEl('clipPath', defs, { id: `v${vi}c${ci}` });
        svgEl('circle', clip, { cx: c.cx, cy: c.cy, r: c.r });
        const el = svgEl('circle', g, { cx: c.cx, cy: c.cy, r: c.r, fill: hexA(k.c, 0.1), stroke: k.c, 'stroke-width': 2 });
        return { c, el };
      });
      const ik = col(V.inter.color || 'ok');
      let inner = g;
      for (let ci = 1; ci < V.circles.length; ci++) inner = svgEl('g', inner, { 'clip-path': `url(#v${vi}c${ci})` });
      const c0 = V.circles[0];
      const interEl = svgEl('circle', inner, { cx: c0.cx, cy: c0.cy, r: c0.r, fill: ik.c });
      updaters.push((t) => {
        for (const { c, el } of circles) {
          const o = vis(t, c.at, V.until);
          el.style.opacity = o;
          el.setAttribute('r', c.r * (0.7 + 0.3 * o));
        }
        const io = vis(t, V.inter.at, V.until);
        interEl.style.opacity = io * (0.78 + 0.12 * Math.sin(t * 5));
      });
    });

    (scene.bars || []).forEach((B, bi) => {
      const g = svgEl('g', front);
      const clip = svgEl('clipPath', defs, { id: `bar${bi}` });
      svgEl('rect', clip, { x: B.x, y: B.y, width: B.w, height: B.h, rx: B.h / 2 });
      svgEl('rect', g, { x: B.x, y: B.y, width: B.w, height: B.h, rx: B.h / 2, fill: '#e9edf3' });
      const segG = svgEl('g', g, { 'clip-path': `url(#bar${bi})` });
      const maxSegs = Math.max(...B.states.map((s) => s.segs.length));
      const segEls = [];
      for (let i = 0; i < maxSegs; i++) segEls.push(svgEl('rect', segG, { x: B.x, y: B.y, width: 0, height: B.h }));
      const patterns = {};
      const fillFor = (seg) => {
        const k = col(seg.color);
        if (!seg.striped) return k.c;
        if (!patterns[k.c]) {
          const id = `stripe${bi}${Object.keys(patterns).length}`;
          const p = svgEl('pattern', defs, { id, width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
          svgEl('rect', p, { width: 8, height: 8, fill: hexA(k.c, 0.35) });
          svgEl('rect', p, { width: 4, height: 8, fill: k.c });
          patterns[k.c] = `url(#${id})`;
        }
        return patterns[k.c];
      };
      updaters.push((t) => {
        g.style.opacity = vis(t, B.at, B.until);
        let idx = -1;
        B.states.forEach((s, i) => {
          if (t >= s.at) idx = i;
        });
        const cur = B.states[Math.max(0, idx)];
        const prev = idx > 0 ? B.states[idx - 1] : cur;
        const k = idx > 0 ? appear(t, cur.at, 0.6) : 1;
        let x = B.x;
        for (let i = 0; i < maxSegs; i++) {
          const a = prev.segs[i] ? prev.segs[i].v : 0;
          const b = cur.segs[i] ? cur.segs[i].v : 0;
          const v = a + (b - a) * k;
          const w = (v / B.max) * B.w;
          const seg = cur.segs[i] || prev.segs[i];
          segEls[i].setAttribute('x', x);
          segEls[i].setAttribute('width', Math.max(0, w));
          if (seg) segEls[i].setAttribute('fill', fillFor(seg));
          x += w;
        }
      });
    });

    const caps = scene.captions || [];
    caps.forEach((cap, i) => {
      const k = col(cap.color || '#0f172a');
      const num = cap.num === false ? '' : `<span class="num" style="background:${k.c}">${i + 1}/${caps.length}</span>`;
      const d = div('caption', stage, `<div class="box">${num}<span>${cap.text}</span></div>`);
      updaters.push((t) => {
        const next = caps[i + 1];
        const o = appear(t, cap.at, 0.35) * (next ? 1 - appear(t, next.at, 0.3) : 1);
        d.style.opacity = o;
        d.style.transform = `translateY(${(1 - appear(t, cap.at, 0.35)) * 8}px)`;
      });
    });

    window.__ready = true;
  }

  function renderAt(t) {
    for (const f of updaters) f(t);
  }

  window.defineScene = (factory) => {
    window.__sceneFactory = factory;
  };
  window.Engine = {
    mount,
    renderAt,
    meta: () => ({ duration: scene.duration, hold: scene.hold ?? 2, fps: scene.fps ?? 15 }),
  };
})();
