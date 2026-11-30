defineScene(({ L }) => {
  const SHIP = 2.2;
  const REG = 3.8;
  const DEPLOY = 4.8;
  const SWITCH = 6.0;
  const RB = 8.0;
  const RETIRE = 9.6;

  const toA = (t) => [
    { on: 'sp', at: t, dur: 0.35, color: 'user', r: 4 },
    { on: 'pa', at: t + 0.35, dur: 0.5, color: 'user', r: 4 },
  ];
  const toB = (t) => [
    { on: 'sp', at: t, dur: 0.35, color: 'user', r: 4 },
    { on: 'pb', at: t + 0.35, dur: 0.5, color: 'user', r: 4 },
  ];

  return {
    duration: 11.2,
    hold: 2.5,
    title: L('Agent 发布与回滚', 'Releasing and rolling back an agent'),
    subtitle: L(
      '每个版本一个 Temporal task queue：新会话跟随发布指针，进行中的任务始终由锁定版本的 Worker 跑完',
      'One Temporal task queue per version: new sessions follow the release pointer, in-flight runs finish on their pinned version',
    ),

    nodes: [
      { id: 'git', x: 36, y: 100, w: 196, h: 68, color: 'agent', icon: 'git', at: 0.2, highlight: [[SHIP, SHIP + 0.6]],
        title: L('Git 提交', 'Git commit'), sub: 'dns-diagnosis 1.5.0' },
      { id: 'ci', x: 272, y: 100, w: 296, h: 68, color: 'agent', icon: 'flask', at: 0.3, highlight: [[SHIP + 0.4, REG]],
        title: L('CI 门禁', 'CI gate'), sub: L('schema · 确定性 · 评测', 'schema · determinism · evals'),
        states: [
          { at: SHIP + 0.6, sub: L('schema 通过', 'schema passed') },
          { at: SHIP + 1.0, sub: L('确定性检查通过', 'determinism passed') },
          { at: SHIP + 1.4, sub: L('评测通过率 0.91 ≥ 0.85', 'eval pass rate 0.91 ≥ 0.85') },
        ],
        badges: [{ at: SHIP + 1.5, type: 'ok' }] },
      { id: 'registry', x: 608, y: 100, w: 236, h: 68, color: 'agent', icon: 'box', at: 0.4, highlight: [[REG, REG + 0.9]],
        title: L('Agent 目录', 'Agent catalog'), sub: L('已登记 1.4.0', '1.4.0 registered'),
        states: [{ at: REG + 0.2, sub: L('新增不可变版本 1.5.0', 'immutable 1.5.0 added') }] },
      { id: 'release', x: 884, y: 100, w: 280, h: 68, color: 'agent', icon: 'rocket', at: 0.5, highlight: [[REG + 0.6, SWITCH + 0.4]],
        title: L('发布控制器', 'Release controller'), sub: L('GitOps 同步', 'GitOps sync') },

      { id: 'sessions', x: 36, y: 330, w: 176, h: 66, color: 'user', icon: 'chat', at: 0.4,
        title: L('新会话', 'New sessions'), sub: L('跟随发布指针', 'follow the pointer') },
      { id: 'pointer', x: 250, y: 330, w: 250, h: 66, color: 'agent', icon: 'pointer', at: 0.5,
        highlight: [[SWITCH, SWITCH + 0.9], [RB, RB + 0.9]],
        title: L('发布指针 · prod', 'Release pointer · prod'), sub: 'dns-diagnosis → 1.4.0',
        states: [
          { at: SWITCH, sub: 'dns-diagnosis → 1.5.0' },
          { at: RB, sub: L('dns-diagnosis → 1.4.0（回滚）', 'dns-diagnosis → 1.4.0 (rollback)'), border: 'bad' },
        ] },
      { id: 'poolA', x: 560, y: 212, w: 604, h: 108, color: 'runtime', icon: 'cpu', at: 0.6,
        title: 'v1.4.0 · task queue dns-diagnosis-v1-4-0',
        sub: L('运行中 3 · 接收新会话', '3 running · taking new sessions'),
        states: [
          { at: SWITCH, sub: L('运行中 3 · 不再接收新会话，已有任务继续执行', '3 running · no new sessions, in-flight runs continue') },
          { at: SWITCH + 0.9, sub: L('运行中 2 · 不再接收新会话，已有任务继续执行', '2 running · no new sessions, in-flight runs continue') },
          { at: SWITCH + 1.6, sub: L('运行中 1 · 不再接收新会话，已有任务继续执行', '1 running · no new sessions, in-flight runs continue') },
          { at: RB, sub: L('运行中 1 · 重新接收新会话', '1 running · taking new sessions again') },
          { at: RB + 1.1, sub: L('运行中 3 · 接收新会话', '3 running · taking new sessions') },
        ] },
      { id: 'poolB', x: 560, y: 352, w: 604, h: 108, color: 'runtime', icon: 'cpu', at: DEPLOY + 0.2,
        highlight: [[DEPLOY + 0.2, SWITCH + 0.6]],
        title: 'v1.5.0 · task queue dns-diagnosis-v1-5-0',
        sub: L('部署中…', 'deploying…'),
        states: [
          { at: DEPLOY + 0.8, sub: L('就绪 · 等待切换指针', 'ready · waiting for the pointer') },
          { at: SWITCH, sub: L('运行中 0 · 接收新会话', '0 running · taking new sessions') },
          { at: SWITCH + 1.0, sub: L('运行中 2 · 接收新会话', '2 running · taking new sessions') },
          { at: RB, sub: L('运行中 2 · 不再接收新会话，已有任务继续执行', '2 running · no new sessions, in-flight runs continue') },
          { at: RB + 0.8, sub: L('运行中 1 · 不再接收新会话，已有任务继续执行', '1 running · no new sessions, in-flight runs continue') },
          { at: RETIRE, sub: L('运行中 0 · 超过保留期后下线 Worker', '0 running · Workers retired after the grace period'), bg: '#f1f5f9' },
        ],
        badges: [{ at: DEPLOY + 0.8, until: RETIRE, type: 'ok' }] },
    ],

    edges: [
      { id: 'gc', points: [[232, 134], [272, 134]], at: 0.6, color: 'line', states: [{ at: SHIP + 0.2, color: '#7c3aed' }] },
      { id: 'cr', points: [[568, 134], [608, 134]], at: 0.65, color: 'line', states: [{ at: REG - 0.2, color: '#7c3aed' }] },
      { id: 'rr', points: [[844, 134], [884, 134]], at: 0.7, color: 'line', states: [{ at: REG + 0.4, color: '#7c3aed' }] },
      { id: 'deploy', points: [[1150, 168], [1150, 190], [1182, 190], [1182, 406], [1164, 406]], r: 10, at: DEPLOY, color: 'runtime' },
      { id: 'sp', points: [[212, 363], [250, 363]], at: 0.6, color: 'user' },
      { id: 'pa', points: [[500, 363], [560, 266]], curve: true, at: 0.7, color: 'agent',
        states: [{ at: SWITCH, color: '#cbd5e1' }, { at: RB, color: '#7c3aed' }] },
      { id: 'pb', points: [[500, 363], [560, 406]], curve: true, at: SWITCH, color: 'agent',
        states: [{ at: RB, color: '#cbd5e1' }] },
    ],

    packets: [
      ...toA(0.9),
      ...toA(1.7),
      { on: 'gc', at: SHIP + 0.1, dur: 0.4, color: 'agent' },
      { on: 'cr', at: REG - 0.3, dur: 0.4, color: 'agent' },
      { on: 'rr', at: REG + 0.4, dur: 0.4, color: 'agent' },
      { on: 'deploy', at: DEPLOY, dur: 0.7, color: 'runtime' },
      ...toB(SWITCH + 0.3),
      ...toB(SWITCH + 1.0),
      ...toA(RB + 0.3),
      ...toA(RB + 1.0),
    ],

    texts: [
      { x: 560, y: 488, size: 13, color: '#475569', at: 0.8,
        text: L(
          '任务在受理时锁定 agent_version，恢复和重试都由同一版本的 Worker 执行',
          'Each run pins its agent_version at acceptance; retries and recovery use the same version',
        ) },
      { x: 560, y: 512, size: 13, color: '#475569', at: 0.9,
        text: L('下线条件：该版本没有未结束的运行，且超过保留期', 'Retire a version only when it has no open runs and the grace period has passed') },
    ],

    captions: [
      { at: 0.3, color: '#d97706', text: L('当前 prod 运行 v1.4.0，新会话都进入它的 task queue', 'prod runs v1.4.0; new sessions land on its task queue') },
      { at: SHIP, color: '#7c3aed', text: L('提交 1.5.0：CI 校验 schema 和确定性，并运行评测', 'Ship 1.5.0: CI checks schema and determinism, then runs evals') },
      { at: REG, color: '#7c3aed', text: L('登记不可变版本，发布控制器部署新版本的 Worker', 'Register an immutable version and deploy Workers for its queue') },
      { at: SWITCH, color: '#7c3aed', text: L('Worker 就绪后才切换指针；旧任务继续在 v1.4.0 上跑完', 'Flip the pointer only once Workers are ready; old runs finish on v1.4.0') },
      { at: RB, color: '#dc2626', text: L('回滚：只把指针切回 1.4.0，不需要重新部署', 'Rollback: flip the pointer back to 1.4.0, no redeploy needed') },
      { at: RETIRE, color: '#475569', text: L('没有未结束的运行后，下线该版本的 Worker', 'Once no runs remain, retire that version’s Workers') },
    ],
  };
});
