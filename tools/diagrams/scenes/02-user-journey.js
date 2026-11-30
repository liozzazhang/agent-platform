defineScene(({ L }) => {
  const S = [0.8, 2.45, 4.1, 5.75, 7.4, 9.05];
  const END = 12.5;
  const steps = [
    { icon: 'idcard', color: 'user', title: L('SSO 登录', 'Sign in'), sub: L('OIDC · PKCE', 'Corporate SSO') },
    { icon: 'box', color: 'agent', title: L('选择 Agent', 'Pick agent'), sub: L('按可见性过滤', 'Filtered by access') },
    { icon: 'file', color: 'agent', title: L('读取 Manifest', 'Read Manifest'), sub: L('需求与上限', 'Needs & limits') },
    { icon: 'key', color: 'user', title: L('绑定连接', 'Connect'), sub: L('匹配已有连接', 'Match connections') },
    { icon: 'sparkle', color: 'platform', title: L('选择模型', 'Pick model'), sub: L('三方取交集', 'Intersection') },
    { icon: 'chat', color: 'user', title: L('开始对话', 'Chat'), sub: L('流式 · 带证据', 'Streamed · cited') },
  ];
  const X = (i) => 36 + i * 189;
  const until = (i) => (i + 1 < S.length ? S[i + 1] : undefined);

  return {
    duration: END,
    hold: 2.5,
    title: L('用户使用 Agent 的完整路径', 'How a user runs an agent'),
    subtitle: L(
      'Manifest 让平台自动完成连接绑定、模型筛选和权限校验，用户只需要对话',
      'The Manifest lets the platform bind connections, filter models and enforce limits, so the user just chats',
    ),

    nodes: steps.map((s, i) => ({
      id: `s${i}`,
      x: X(i),
      y: 100,
      w: 172,
      h: 64,
      color: s.color,
      icon: s.icon,
      title: s.title,
      sub: s.sub,
      at: 0.1 + i * 0.08,
      highlight: [[S[i], until(i) ?? END + 1]],
      badges: [{ at: i === 5 ? 11.6 : S[i + 1], type: 'ok' }],
    })),

    edges: steps.slice(0, -1).map((_, i) => ({
      id: `e${i}`,
      points: [[X(i) + 172, 132], [X(i + 1), 132]],
      at: 0.5,
      dur: 0.3,
      color: 'line',
      states: [{ at: S[i + 1] - 0.1, color: '#2563eb' }],
    })),

    packets: steps.slice(0, -1).map((_, i) => ({ on: `e${i}`, at: S[i + 1] - 0.35, dur: 0.35, color: 'user', r: 4 })),

    panels: [
      {
        x: 36, y: 196, w: 724, h: 370, at: S[0], until: S[1], color: 'user', icon: 'idcard',
        title: L('第 1 步 · SSO 登录', 'Step 1 · Sign in with SSO'),
        lines: [
          { text: L('Web 使用 OIDC 授权码 + PKCE，CLI 使用 Device Code 登录', 'Web uses OIDC auth code + PKCE; the CLI uses the Device Code flow'), color: '#475569', at: S[0] + 0.2 },
          { kind: 'dot', markColor: 'user', text: L('身份', 'Identity'), right: 'alice@example.com', at: S[0] + 0.4, gap: 14 },
          { kind: 'dot', markColor: 'user', text: L('团队（来自 SSO 组）', 'Team (from SSO groups)'), right: 'team-dns', at: S[0] + 0.55 },
          { kind: 'dot', markColor: 'user', text: L('成本中心', 'Cost center'), right: 'CC-1024', at: S[0] + 0.7 },
          { kind: 'dot', markColor: 'platform', text: L('本月剩余预算', 'Budget left this month'), right: '$86.40 / $100', at: S[0] + 0.85 },
        ],
      },
      {
        x: 36, y: 196, w: 724, h: 370, at: S[1], until: S[2], color: 'agent', icon: 'box',
        title: L('第 2 步 · 选择 Agent', 'Step 2 · Pick an agent'),
        lines: [
          { text: L('只列出 visibility 中包含当前用户的 Agent', 'Only agents whose visibility includes you are listed'), color: '#475569', at: S[1] + 0.2 },
          { kind: 'ok', text: L('DNS 诊断 · v1.4.0', 'DNS diagnosis · v1.4.0'), bold: true, at: S[1] + 0.4, gap: 14,
            chips: [{ text: L('T0 只读', 'T0 read-only'), color: 'ok' }, { text: 'team-dns', color: 'agent' }] },
          { kind: 'ok', text: L('发布失败分析 · v0.9.2', 'Release failure analysis · v0.9.2'), at: S[1] + 0.55,
            chips: [{ text: L('T0 只读', 'T0 read-only'), color: 'ok' }] },
          { kind: 'bad', strike: true, text: L('数据库变更助手 · v0.3.0', 'DB change assistant · v0.3.0'), at: S[1] + 0.7,
            chips: [{ text: L('你不在可见范围内', 'not visible to you'), color: 'bad' }] },
        ],
      },
      {
        x: 36, y: 196, w: 724, h: 370, at: S[2], until: S[3], variant: 'code', icon: 'file',
        title: 'dns-diagnosis@1.4.0 · Manifest',
        lines: [
          { mono: true, text: L('# 由开发者编写，平台读取', '# Written by the developer, read by the platform'), color: '#64748b', at: S[2] + 0.15 },
          { mono: true, text: 'connections:', at: S[2] + 0.3 },
          { mono: true, text: '  - connectorType: kubernetes', color: '#93c5fd', at: S[2] + 0.4 },
          { mono: true, text: '    scopes: [k8s:read:events, k8s:read:pods]', at: S[2] + 0.5 },
          { mono: true, text: '  - connectorType: prometheus', color: '#93c5fd', at: S[2] + 0.6 },
          { mono: true, text: '    scopes: [prom:read:query]', at: S[2] + 0.7 },
          { mono: true, text: 'models:', at: S[2] + 0.8 },
          { mono: true, text: '  reasoning:', at: S[2] + 0.9 },
          { mono: true, text: '    default: gpt-frontier', color: '#5eead4', at: S[2] + 1.0 },
          { mono: true, text: '    allowed: [gpt-frontier, deepseek-reasoner, qwen-max]', color: '#5eead4', at: S[2] + 1.1 },
          { mono: true, text: 'budget: { maxCostUsd: 2.00, maxSteps: 30 }', color: '#fcd34d', at: S[2] + 1.2 },
        ],
      },
      {
        x: 36, y: 196, w: 724, h: 370, at: S[3], until: S[4], color: 'user', icon: 'key',
        title: L('第 4 步 · 绑定连接', 'Step 4 · Bind connections'),
        lines: [
          { text: L('按 Connector Type 和目标集群，匹配你和团队已有的连接', "Matched by connector type and target cluster across yours and your team's"), color: '#475569', at: S[3] + 0.2 },
          { kind: 'ok', text: 'kubernetes → team-dns-prod-east-readonly', mono: true, at: S[3] + 0.4, gap: 14,
            chips: [{ text: L('团队连接', 'team'), color: 'user' }] },
          { kind: 'ok', text: 'prometheus → prom-prod-east', mono: true, at: S[3] + 0.55,
            chips: [{ text: L('团队连接', 'team'), color: 'user' }] },
          { kind: 'dot', text: L('缺少连接时，对话中会引导你选择或新建', 'If one is missing, the chat asks you to pick or create one'), at: S[3] + 0.75, gap: 10 },
          { kind: 'dot', markColor: 'bad', text: L('Agent 代码和模型都看不到凭证本身', 'Neither the agent code nor the model ever sees the secret'), at: S[3] + 0.9 },
        ],
      },
      {
        x: 36, y: 196, w: 724, h: 370, at: S[4], until: S[5], color: 'platform', icon: 'sparkle',
        title: L('第 5 步 · 选择模型', 'Step 5 · Pick a model'),
        lines: [
          { text: L('可选模型 = Agent 可选列表 ∩ 平台可用模型 ∩ 配额允许', 'Choices = agent allow-list ∩ platform catalog ∩ your quota'), bold: true, at: S[4] + 0.2 },
          { kind: 'ok', text: 'gpt-frontier', mono: true, right: L('预估 $0.18 / 轮', '≈ $0.18 / turn'), at: S[4] + 0.4, gap: 14,
            chips: [{ text: L('默认', 'default'), color: 'platform' }] },
          { kind: 'ok', text: 'deepseek-reasoner', mono: true, right: L('预估 $0.04 / 轮', '≈ $0.04 / turn'), at: S[4] + 0.55 },
          { kind: 'bad', strike: true, text: 'qwen-max', mono: true, at: S[4] + 0.7,
            chips: [{ text: L('该环境未上架', 'not listed in this env'), color: 'bad' }] },
          { kind: 'dot', text: L('模型在运行开始时锁定，中途切换从下一轮生效', 'Locked when the run starts; switching applies from the next turn'), at: S[4] + 0.9, gap: 10 },
        ],
      },
      {
        x: 36, y: 196, w: 724, h: 370, at: S[5], color: 'user', icon: 'chat',
        title: L('DNS 诊断 · gpt-frontier', 'DNS diagnosis · gpt-frontier'),
        lines: [
          { bubble: 'user', text: L('prod-east 上 api.example.com 解析偶发超时，帮忙看看', 'api.example.com intermittently times out on prod-east. Can you take a look?'), at: S[5] + 0.2 },
          {
            bubble: 'agent', type: true, at: S[5] + 0.8, typeDur: 1.8,
            text: L(
              '结论：10:05–10:20 CoreDNS 向上游转发的超时率升到 18%，同时段节点 dns-2 出现丢包。建议先把 dns-2 移出上游列表，再确认上游 DNS 的健康状态。',
              'Conclusion: between 10:05 and 10:20, CoreDNS upstream forwards timed out at 18% while node dns-2 dropped packets. Take dns-2 out of the upstream list, then check upstream DNS health.',
            ),
          },
          { text: '', at: S[5] + 2.7, chips: [
            { text: L('证据 ev-102', 'evidence ev-102'), color: 'platform' },
            { text: L('证据 ev-107', 'evidence ev-107'), color: 'platform' },
            { text: L('本轮 $0.21', 'this turn $0.21'), color: 'ext' },
          ] },
        ],
      },
      {
        x: 780, y: 196, w: 384, h: 370, at: S[0], color: 'runtime', icon: 'lock',
        title: L('本次会话锁定', 'Locked for this session'),
        lines: [
          { kind: 'ok', text: L('身份', 'Identity'), right: 'alice · team-dns', at: S[0] + 0.9, gap: 6 },
          { kind: 'ok', text: 'Agent', right: 'dns-diagnosis@1.4.0', at: S[1] + 0.9 },
          { kind: 'ok', text: L('权限上限', 'Scope limit'), right: 'k8s:read · prom:read', at: S[2] + 1.3 },
          { kind: 'ok', text: L('连接', 'Connections'), right: L('2 个团队连接', '2 team connections'), at: S[3] + 1.0 },
          { kind: 'ok', text: L('模型', 'Model'), right: 'gpt-frontier', at: S[4] + 1.0 },
          { kind: 'ok', text: L('单次预算', 'Run budget'), right: '$2.00', at: S[4] + 1.15 },
          { kind: 'ok', markColor: 'platform', text: L('报告已生成', 'Report ready'), right: L('$0.21 · 2 条证据', '$0.21 · 2 evidence'), at: 11.6, gap: 10 },
        ],
      },
    ],

    captions: [
      { at: S[0], color: '#2563eb', text: L('SSO 登录：身份、团队和预算都来自企业 SSO', 'Sign in: identity, team and budget come from corporate SSO') },
      { at: S[1], color: '#7c3aed', text: L('选择 Agent：只显示你有权使用的 Agent', 'Pick an agent: you only see agents you may use') },
      { at: S[2], color: '#7c3aed', text: L('读取 Manifest：平台知道它需要什么、最多能做什么', 'Read the Manifest: what it needs and the most it may do') },
      { at: S[3], color: '#2563eb', text: L('绑定连接：凭证由平台托管，Agent 只拿到结果', 'Bind connections: the platform holds secrets, the agent gets results') },
      { at: S[4], color: '#0d9488', text: L('选择模型：在 Agent、平台、配额三方的交集里选', 'Pick a model: from the overlap of agent, platform and quota') },
      { at: S[5], color: '#2563eb', text: L('开始对话：流式输出，结论附带证据和费用', 'Chat: a streamed answer with evidence and cost') },
    ],
  };
});
