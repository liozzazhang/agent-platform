defineScene(({ L }) => {
  const P2 = 7.8;
  return {
    duration: 11.6,
    hold: 2.5,
    title: L('凭证解析与权限交集', 'Credential resolution and permission intersection'),
    subtitle: L(
      '凭证由平台统一托管，每一次工具调用都在网关内取交集、注入凭证、脱敏和审计',
      'The platform holds every credential; each tool call is intersected, injected, redacted and audited in the gateway',
    ),

    bands: [{ x: 300, y: 92, w: 590, h: 476, color: 'runtime', label: L('工具网关', 'TOOL GATEWAY'), at: 0.2 }],

    nodes: [
      { id: 'worker', x: 36, y: 118, w: 230, h: 70, color: 'runtime', icon: 'cpu', at: 0.3,
        title: 'Agent Worker', sub: 'dns-diagnosis@1.4.0',
        badges: [{ at: 6.9, until: P2, type: 'ok' }, { at: 9.6, type: 'bad' }] },
      { id: 'vault', x: 920, y: 120, w: 244, h: 64, color: 'ext', icon: 'lock', at: 0.5, highlight: [[4.6, 5.4]],
        title: L('凭证库', 'Secret store'), sub: L('CredentialStore 接口', 'CredentialStore API') },
      { id: 'k8s', x: 920, y: 270, w: 244, h: 70, color: 'ext', icon: 'server', at: 0.6, highlight: [[5.4, 6.3]],
        title: 'Kubernetes · prod-east', sub: L('以连接身份调用', 'Called as the connection') },
      { id: 'audit', x: 920, y: 430, w: 244, h: 64, color: 'ext', icon: 'file', at: 0.7, highlight: [[6.3, 7.1], [9.2, 10.2]],
        title: L('审计日志', 'Audit log'), sub: L('只追加', 'Append-only') },
    ],

    edges: [
      { id: 'req', points: [[266, 153], [316, 153]], at: 0.8, color: 'runtime', states: [{ at: P2, color: '#dc2626' }] },
      { id: 'vault', points: [[878, 152], [920, 152]], at: 0.9, color: 'line' },
      { id: 'k8s', points: [[878, 305], [920, 305]], at: 0.95, color: 'line' },
      { id: 'audit', points: [[878, 462], [920, 462]], at: 1.0, color: 'line' },
    ],

    packets: [
      { on: 'req', at: 1.2, dur: 0.45, color: 'runtime' },
      { on: 'vault', at: 4.6, dur: 0.4, color: 'ext' },
      { on: 'vault', at: 5.0, dur: 0.4, color: 'ext', reverse: true, tag: 'token' },
      { on: 'k8s', at: 5.4, dur: 0.45, color: 'runtime' },
      { on: 'k8s', at: 5.85, dur: 0.45, color: 'platform', reverse: true },
      { on: 'audit', at: 6.35, dur: 0.45, color: 'ext' },
      { on: 'req', at: 6.6, dur: 0.45, color: 'platform', reverse: true, tag: 'ev-102' },
      { on: 'req', at: P2 + 0.2, dur: 0.45, color: 'bad' },
      { on: 'audit', at: 9.2, dur: 0.45, color: 'bad' },
      { on: 'req', at: 9.5, dur: 0.45, color: 'bad', reverse: true },
    ],

    panels: [
      { x: 36, y: 206, w: 250, h: 150, variant: 'code', icon: 'terminal', at: 1.0, until: P2, title: L('工具调用', 'Tool call'),
        lines: [
          { mono: true, text: 'k8s.list_events(', at: 1.0 },
          { mono: true, text: '  cluster="prod-east",', at: 1.0 },
          { mono: true, text: '  ns="kube-system")', color: '#5eead4', at: 1.0 },
        ] },
      { x: 36, y: 206, w: 250, h: 150, variant: 'code', icon: 'terminal', at: P2, title: L('工具调用', 'Tool call'),
        lines: [
          { mono: true, text: 'k8s.list_pods(', at: P2 },
          { mono: true, text: '  cluster="prod-east",', at: P2 },
          { mono: true, text: '  ns="payments")', color: '#fca5a5', at: P2 },
        ] },
      { x: 36, y: 374, w: 250, h: 192, color: 'platform', icon: 'check', at: 6.8, until: P2, title: L('返回给 Agent', 'Back to the agent'),
        lines: [
          { kind: 'ok', text: 'evidence_id: ev-102', mono: true, at: 6.9 },
          { kind: 'ok', text: L('12 条 Event，已脱敏', '12 events, redacted'), at: 7.0 },
          { kind: 'ok', text: L('不包含任何凭证', 'No secret included'), at: 7.1 },
        ] },
      { x: 36, y: 374, w: 250, h: 192, color: 'bad', icon: 'x', at: 9.6, title: L('返回给 Agent', 'Back to the agent'),
        lines: [
          { kind: 'bad', text: L('拒绝：权限不足', 'Denied: out of scope'), bold: true, at: 9.7 },
          { kind: 'dot', text: L('缺少 payments 命名空间', 'Missing ns: payments'), at: 9.8 },
          { kind: 'dot', text: L('已记入审计', 'Recorded in audit'), at: 9.9 },
        ] },

      { x: 316, y: 128, w: 292, h: 424, color: 'runtime', icon: 'shield', at: 0.6, until: P2, title: L('网关检查', 'Gateway checks'),
        lines: [
          { kind: 'ok', gap: 4, text: L('按 run_id 反查运行上下文', 'Resolve context by run_id'), at: 1.7 },
          { kind: 'ok', gap: 4, text: L('目标在运行范围内', 'Target is within run scope'), at: 2.1 },
          { kind: 'ok', gap: 4, text: L('三方权限取交集', 'Intersect permissions'), at: 3.9 },
          { kind: 'ok', gap: 4, text: L('读取连接凭证', 'Fetch connection secret'), at: 4.6 },
          { kind: 'ok', gap: 4, text: L('以连接身份调用', 'Call as the connection'), at: 5.4 },
          { kind: 'ok', gap: 4, text: L('脱敏，生成 evidence_id', 'Redact, mint evidence_id'), at: 6.2 },
          { kind: 'ok', gap: 4, text: L('写入审计', 'Write audit record'), at: 6.4 },
        ] },
      { x: 316, y: 128, w: 292, h: 424, color: 'bad', icon: 'shield', at: P2, title: L('网关检查', 'Gateway checks'),
        lines: [
          { kind: 'ok', gap: 4, text: L('按 run_id 反查运行上下文', 'Resolve context by run_id'), at: P2 + 0.6 },
          { kind: 'ok', gap: 4, text: L('目标集群在运行范围内', 'Cluster is within run scope'), at: P2 + 0.8 },
          { kind: 'bad', gap: 4, text: L('payments 不在交集内', 'payments is not allowed'), at: P2 + 1.1 },
          { kind: 'bad', gap: 4, text: L('不读取凭证，拒绝调用', 'No secret fetched, denied'), at: P2 + 1.3 },
          { kind: 'ok', gap: 4, text: L('写入审计（拒绝原因）', 'Audit the denial reason'), at: P2 + 1.5 },
        ] },
      { x: 622, y: 128, w: 256, h: 424, color: 'ok', icon: 'layers', at: 0.7, title: L('有效权限 = 交集', 'Effective = intersection') },
    ],

    venns: [
      {
        circles: [
          { cx: 750, cy: 262, r: 62, color: 'user', at: 2.6 },
          { cx: 716, cy: 318, r: 62, color: 'agent', at: 3.0 },
          { cx: 784, cy: 318, r: 62, color: 'runtime', at: 3.4 },
        ],
        inter: { at: 3.9, color: 'ok' },
      },
    ],

    texts: [
      { x: 750, y: 166, align: 'center', size: 12.5, weight: 700, color: 'user', at: 2.6, text: L('用户权限（平台 ACL）', 'User (platform ACL)') },
      { x: 750, y: 183, align: 'center', size: 11.5, color: '#64748b', at: 2.6, text: 'kube-system, dns · read' },
      { x: 690, y: 392, align: 'center', size: 12.5, weight: 700, color: 'agent', at: 3.0, text: L('Manifest 上限', 'Manifest limit') },
      { x: 690, y: 409, align: 'center', size: 11.5, color: '#64748b', at: 3.0, text: 'events · pods · logs' },
      { x: 812, y: 392, align: 'center', size: 12.5, weight: 700, color: 'runtime', at: 3.4, text: L('连接权限', 'Connection') },
      { x: 812, y: 409, align: 'center', size: 11.5, color: '#64748b', at: 3.4, text: 'events · pods' },
      { x: 750, y: 452, align: 'center', size: 13, weight: 700, color: 'ok', at: 3.9, text: L('交集', 'Result'),
        states: [{ at: P2 + 1.1, text: L('请求的范围', 'Requested'), color: 'bad' }] },
      { x: 750, y: 474, align: 'center', size: 12, mono: true, color: '#0f172a', at: 3.9, text: 'events · pods @ kube-system, dns',
        states: [{ at: P2 + 1.1, text: L('pods @ payments ∉ 交集', 'pods @ payments ∉ result'), color: 'bad' }] },
    ],

    captions: [
      { at: 0.3, color: '#d97706', text: L('Agent 请求读取 prod-east 上的 Event', 'The agent asks to read events on prod-east') },
      { at: 1.7, color: '#d97706', text: L('网关按 run_id 反查上下文，不信任 Worker 传入的身份', 'The gateway resolves context from run_id and never trusts the worker') },
      { at: 2.6, color: '#16a34a', text: L('有效权限 = 用户权限 ∩ Manifest 上限 ∩ 连接权限', 'Effective permission = user ∩ Manifest limit ∩ connection') },
      { at: 4.6, color: '#475569', text: L('凭证只在网关内使用，Agent 和模型都看不到', 'Secrets stay in the gateway; the agent and model never see them') },
      { at: 5.4, color: '#0d9488', text: L('以连接身份调用，结果脱敏并生成 evidence_id', 'Called as the connection; results are redacted and cited') },
      { at: P2, color: '#dc2626', text: L('越权请求：payments 不在交集内，直接拒绝并记入审计', 'Out of scope: payments is not allowed, so the call is denied and audited') },
    ],
  };
});
