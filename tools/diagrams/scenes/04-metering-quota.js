defineScene(({ L }) => {
  const RES = 1.4;
  const NORM = 3.8;
  const PRICE = 5.0;
  const SETTLE = 6.4;
  const EVENT = 7.6;
  const sq = (c, striped) =>
    `<span style="display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px;background:${
      striped ? `repeating-linear-gradient(45deg,${c} 0 3px,${c}55 3px 6px)` : c
    }"></span>`;

  return {
    duration: 10,
    hold: 2.5,
    title: L('模型调用计量与配额结算', 'Metering a model call and settling quota'),
    subtitle: L(
      '每个模型有自己的计费规则，平台统一换算成金额：先预留，再按价目卡计价，最后结算',
      'Every model has its own pricing; the platform converts it all to money: reserve, price with the rate card, settle',
    ),

    nodes: [
      { id: 'worker', x: 36, y: 102, w: 210, h: 68, color: 'runtime', icon: 'cpu', at: 0.2,
        title: 'Agent Worker', sub: L('槽位 reasoning', 'slot: reasoning') },
      { id: 'gw', x: 330, y: 102, w: 330, h: 68, color: 'platform', icon: 'coins', at: 0.3, highlight: [[RES, SETTLE + 0.8]],
        title: L('模型网关', 'Model gateway'), sub: L('预留 → 调用 → 标准化 → 计价 → 结算', 'reserve → call → normalize → price → settle') },
      { id: 'provider', x: 944, y: 102, w: 220, h: 68, color: 'ext', icon: 'cloud', at: 0.4, highlight: [[2.6, 3.4]],
        title: L('模型供应商', 'Model provider'), sub: 'gpt-frontier · openai' },
    ],

    edges: [
      { id: 'wg', points: [[246, 136], [330, 136]], at: 0.5, color: 'runtime' },
      { id: 'gp', points: [[660, 136], [944, 136]], at: 0.6, color: 'line',
        label: { text: L('转换为供应商格式', 'provider format'), x: 802, y: 120 } },
    ],

    packets: [
      { on: 'wg', at: 0.9, dur: 0.45, color: 'runtime', tag: 'max_tokens=2000' },
      { on: 'gp', at: 2.4, dur: 0.6, color: 'platform' },
      { on: 'gp', at: 3.1, dur: 0.6, color: 'ext', reverse: true, tag: 'usage' },
      { on: 'wg', at: EVENT, dur: 0.5, color: 'platform', reverse: true, tag: '$0.0234' },
    ],

    panels: [
      {
        x: 36, y: 194, w: 520, h: 238, color: 'platform', icon: 'activity', at: 0.5, highlight: [[NORM, PRICE]],
        title: L('① 用量标准化', '① Normalize usage'),
        lines: [
          { mono: true, text: L('# OpenAI 返回的原始 usage', '# raw usage returned by OpenAI'), color: '#94a3b8', at: NORM },
          { mono: true, text: 'prompt_tokens             ', right: '10,000', rightMono: true, at: NORM + 0.15 },
          { mono: true, text: '  └ cached_tokens         ', right: '8,000', rightMono: true, at: NORM + 0.3 },
          { mono: true, text: 'completion_tokens         ', right: '1,000', rightMono: true, at: NORM + 0.45 },
          { kind: 'arrow', markColor: 'platform', text: L('映射为平台计量项：input = 10,000 − 8,000', 'mapped to meters: input = 10,000 − 8,000'), at: NORM + 0.7, gap: 4 },
          { text: '', at: NORM + 0.9, chips: [
            { text: 'input 2,000', color: 'platform' },
            { text: 'cache_read 8,000', color: 'platform' },
            { text: 'output 1,000', color: 'platform' },
          ] },
        ],
      },
      {
        x: 580, y: 194, w: 584, h: 238, color: 'platform', icon: 'receipt', at: 0.6, highlight: [[PRICE, SETTLE]],
        title: L('② 按价目卡计价 · gpt-frontier/openai@3', '② Price with rate card gpt-frontier/openai@3'),
        lines: [
          { mono: true, text: 'input       2,000 × $3.00 / M', right: '$0.0060', rightMono: true, at: PRICE + 0.1 },
          { mono: true, text: 'cache_read  8,000 × $0.30 / M', right: '$0.0024', rightMono: true, at: PRICE + 0.25 },
          { mono: true, text: 'output      1,000 × $15.00 / M', right: '$0.0150', rightMono: true, at: PRICE + 0.4 },
          { text: L('倍率：未命中（输入 ≤ 200k）', 'modifiers: none (input ≤ 200k)'), color: '#64748b', right: '× 1', at: PRICE + 0.55 },
          { text: L('平台服务费：$0 / 百万 token', 'platform fee: $0 per M tokens'), color: '#64748b', right: '$0.0000', rightMono: true, at: PRICE + 0.7 },
          { text: L('合计（目录价）', 'Total (list price)'), bold: true, right: '$0.0234', rightMono: true, at: PRICE + 0.9, gap: 2 },
        ],
      },
      {
        x: 36, y: 450, w: 1128, h: 118, color: 'platform', icon: 'gauge', at: 0.7, highlight: [[RES, RES + 1.0], [SETTLE, SETTLE + 1.0]],
        title: L('③ 配额：先预留，后结算 · 本次运行预算 $2.00', '③ Quota: reserve first, settle after · run budget $2.00'),
      },
    ],

    bars: [
      {
        x: 60, y: 500, w: 640, h: 16, max: 2.0, at: 0.7,
        states: [
          { at: 0, segs: [{ v: 0.32, color: 'platform' }] },
          { at: RES, segs: [{ v: 0.32, color: 'platform' }, { v: 0.06, color: 'runtime', striped: true }] },
          { at: SETTLE, segs: [{ v: 0.32, color: 'platform' }, { v: 0.0234, color: '#0f766e' }] },
        ],
      },
    ],

    texts: [
      { x: 60, y: 528, size: 12.5, at: 0.8, text: `${sq('#0d9488')}${L('此前已用 $0.32', 'used so far $0.32')}` },
      { x: 220, y: 528, size: 12.5, at: RES, until: SETTLE, color: 'runtime', text: `${sq('#d97706', true)}${L('预留 $0.06 = 10k × $3/M + 2k × $15/M', 'reserved $0.06 = 10k × $3/M + 2k × $15/M')}` },
      { x: 220, y: 528, size: 12.5, at: SETTLE + 0.2, color: '#0f766e', text: `${sq('#0f766e')}${L('结算 $0.0234，释放 $0.0366', 'settled $0.0234, released $0.0366')}` },
      { x: 760, y: 492, size: 13, weight: 600, at: 0.8, text: L('alice 本月', 'alice this month') },
      { x: 1140, y: 492, size: 13, weight: 700, align: 'right', at: 0.8, text: '$13.5600 / $100',
        states: [{ at: SETTLE + 0.2, text: '$13.5834 / $100', color: 'platform' }] },
      { x: 760, y: 518, size: 13, weight: 600, at: 0.8, text: L('team-dns 本月', 'team-dns this month') },
      { x: 1140, y: 518, size: 13, weight: 700, align: 'right', at: 0.8, text: '$1,204.5000 / $2,000',
        states: [{ at: SETTLE + 0.2, text: '$1,204.5234 / $2,000', color: 'platform' }] },
      { x: 760, y: 544, size: 11.5, color: '#64748b', at: EVENT, text: L('已写入用量事件 ue_01JF…（价目卡版本 @3）', 'usage event ue_01JF… written (rate card @3)') },
    ],

    captions: [
      { at: 0.3, color: '#d97706', text: L('Agent 调用模型：call_model(reasoning, max_tokens=2000)', 'The agent calls call_model(reasoning, max_tokens=2000)') },
      { at: RES, color: '#d97706', text: L('先预留：按估算输入和 max_tokens 折算出 $0.06', 'Reserve first: estimated input + max_tokens priced at $0.06') },
      { at: NORM, color: '#0d9488', text: L('标准化：各家 usage 字段口径不同，统一成平台计量项', 'Normalize: every provider reports usage differently; map to one set of meters') },
      { at: PRICE, color: '#0d9488', text: L('计价：用量 × 单价 × 倍率 + 平台服务费', 'Price: quantity × unit price × modifiers + platform fee') },
      { at: SETTLE, color: '#0f766e', text: L('后结算：按实际 $0.0234 扣减，释放多余的预留', 'Settle: charge the actual $0.0234 and release the rest') },
      { at: EVENT, color: '#0f172a', text: L('每次调用一条用量事件，Showback 按团队、用户、Agent 汇总', 'One usage event per call; showback rolls up by team, user and agent') },
    ],
  };
});
