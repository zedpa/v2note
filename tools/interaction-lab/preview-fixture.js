(() => {
  'use strict';

  const accountId = 'interaction-lab-demo';
  const previewToken = 'interaction-lab-local-fixture';
  const origin = window.location.origin;
  const socketOrigin = origin.replace(/^http:/, 'ws:');
  const previewQuery = new URLSearchParams(window.location.search);
  const session = ['anonymous', 'guide'].includes(previewQuery.get('session')) ? previewQuery.get('session') : 'sample';
  let onboardingDone = session !== 'guide';

  function localDate(daysFromToday, hour, minute = 0) {
    const date = new Date();
    date.setDate(date.getDate() + daysFromToday);
    date.setHours(hour, minute, 0, 0);
    const pad = (number) => String(number).padStart(2, '0');
    const offset = -date.getTimezoneOffset();
    const absoluteOffset = Math.abs(offset);
    const zone = `${offset < 0 ? '-' : '+'}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`;
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
      + `T${pad(date.getHours())}:${pad(date.getMinutes())}:00${zone}`;
  }

  function memoryStorage(initial = []) {
    const entries = new Map(initial);
    return {
      get length() { return entries.size; },
      key(index) { return [...entries.keys()][index] ?? null; },
      getItem(key) { return entries.get(String(key)) ?? null; },
      setItem(key, value) { entries.set(String(key), String(value)); },
      removeItem(key) { entries.delete(String(key)); },
      clear() { entries.clear(); },
    };
  }

  const today = localDate(0, 12).slice(0, 10);
  const yesterday = localDate(-1, 12).slice(0, 10);
  let openOverlay;
  let settings = { dailyNotifications: false, quickCaptureNotification: false };
  let labOptions = {};
  const overlayNames = new Set([
    'search', 'chat', 'review', 'profile', 'user-settings', 'settings', 'notebooks',
    'morning-briefing', 'evening-summary', 'daily-report', 'goals', 'goal-detail', 'project-detail',
    'notifications', 'feedback', 'sidebar', 'timeline', 'todo', 'login', 'register', 'forgot-password',
  ]);
  const authNames = new Set(['login', 'register', 'forgot-password']);
  const isRoot = ['/', '/index.html'].includes(location.pathname);
  let bridgeStatus = isRoot ? 'pending' : 'not-root';
  if (session === 'anonymous' && authNames.has(previewQuery.get('auth'))) window.__labAuthMode = previewQuery.get('auth');
  if (isRoot) setTimeout(() => {
    if (bridgeStatus === 'pending') bridgeStatus = 'unsupported-build';
  }, 2300);
  window.__labGetBridgeStatus = () => bridgeStatus;
  window.__labReportBridge = (status) => { bridgeStatus = status; };
  window.__labRegisterOverlay = (open) => {
    openOverlay = open;
    bridgeStatus = 'ready';
    return () => {
      if (openOverlay !== open) return;
      openOverlay = undefined;
      bridgeStatus = 'pending';
    };
  };
  window.__labOpenOverlay = (name) => {
    const loggedIn = Boolean(localStorage.getItem('voicenote:accessToken'));
    if (name === 'diary-detail' || name === 'record-detail') {
      if (!loggedIn) return false;
      const cards = [...document.querySelectorAll('[data-testid="timeline-card"]')];
      const card = cards.find((element) => element.getClientRects().length);
      if (!card) {
        openOverlay?.('timeline');
        return false;
      }
      if (!card.querySelector('[data-testid="collapse-button"]')) {
        const clamped = card.querySelector('.line-clamp-4');
        if (!clamped || clamped.scrollHeight <= clamped.clientHeight) return false;
        card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
        card.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
      }
      return true;
    }
    if (!overlayNames.has(name) || authNames.has(name) === loggedIn) return false;
    return openOverlay?.(name) ?? false;
  };
  window.__labSetOptions = (next) => { labOptions = { ...labOptions, ...next }; };
  window.addEventListener('message', (event) => {
    if (event.origin !== origin || event.source !== window.parent || event.data?.type !== 'interaction-lab:settings') return;
    if (event.data.settings) window.__labSetOptions(event.data.settings);
  });

  // The original task and calendar views handle touch gestures. Translate a
  // mouse drag in the workbench without changing ordinary clicks or touch input.
  if (window.parent !== window && typeof Touch === 'function' && typeof TouchEvent === 'function') {
    let drag;
    let blockedClick;
    let clickTimer;
    const lockDistance = 8;

    function clearClickBlock() {
      clearTimeout(clickTimer);
      blockedClick = undefined;
    }

    function dispatchTouch(type, gesture, point) {
      if (!gesture.target.isConnected) return;
      const touch = new Touch({
        identifier: gesture.id, target: gesture.target,
        clientX: point.clientX, clientY: point.clientY, screenX: point.screenX, screenY: point.screenY,
        pageX: point.pageX, pageY: point.pageY,
      });
      const touches = type === 'touchstart' || type === 'touchmove' ? [touch] : [];
      gesture.target.dispatchEvent(new TouchEvent(type, {
        bubbles: true, cancelable: true, composed: true,
        touches, targetTouches: touches, changedTouches: [touch],
      }));
    }

    function finishDrag(cancelled) {
      if (!drag) return;
      const gesture = drag;
      drag = undefined;
      if (gesture.direction) {
        blockedClick = gesture.id;
        clickTimer = setTimeout(clearClickBlock, 500);
      }
      if (gesture.direction === 'horizontal') {
        dispatchTouch(cancelled ? 'touchcancel' : 'touchend', gesture, gesture.point);
        if (gesture.target.hasPointerCapture(gesture.id)) gesture.target.releasePointerCapture(gesture.id);
      }
    }

    window.addEventListener('pointerdown', (event) => {
      if (drag) finishDrag(true);
      clearClickBlock();
      if (!event.isTrusted || event.pointerType !== 'mouse' || !event.isPrimary
        || event.button !== 0 || !(event.target instanceof Element)) return;
      const control = event.target.closest('button, a, input, textarea, select, [contenteditable], [role="button"]');
      const calendar = event.target.closest('[data-testid="calendar-strip"]');
      const text = event.target.closest('[data-testid="task-item"] > .pressable');
      const target = calendar ?? (!control && text?.closest('[data-testid="swipeable-task-item"]') ? text : null);
      if (target) drag = { id: event.pointerId, target, start: event, point: event, direction: null };
    }, true);

    function moveDrag(event) {
      const gesture = drag;
      gesture.point = event;
      const x = Math.abs(event.clientX - gesture.start.clientX);
      const y = Math.abs(event.clientY - gesture.start.clientY);
      if (!gesture.direction && Math.max(x, y) > lockDistance) {
        gesture.direction = x > y ? 'horizontal' : 'vertical';
        if (gesture.direction === 'horizontal') {
          if (event.type === 'pointermove' && gesture.target.isConnected) gesture.target.setPointerCapture(gesture.id);
          dispatchTouch('touchstart', gesture, gesture.start);
        }
      }
      if (gesture.direction === 'horizontal') {
        if (event.cancelable) event.preventDefault();
        dispatchTouch('touchmove', gesture, event);
      }
    }

    window.addEventListener('pointermove', (event) => {
      if (drag?.id !== event.pointerId) return;
      if (event.buttons & 1) moveDrag(event);
      else finishDrag(true);
    }, true);
    window.addEventListener('pointerup', (event) => {
      if (drag?.id !== event.pointerId) return;
      moveDrag(event);
      finishDrag(false);
    }, true);
    for (const type of ['pointercancel', 'lostpointercapture']) {
      window.addEventListener(type, (event) => {
        if (drag?.id === event.pointerId) finishDrag(true);
      }, true);
    }
    window.addEventListener('blur', () => finishDrag(true));
    window.addEventListener('pagehide', () => finishDrag(true));
    window.addEventListener('click', (event) => {
      if (blockedClick === undefined || event.detail === 0
        || (event.pointerType && (event.pointerType !== 'mouse' || event.pointerId !== blockedClick))) return;
      clearClickBlock();
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  const denied = () => Promise.reject(new DOMException('Preview permissions are disabled', 'NotAllowedError'));
  const media = navigator.mediaDevices;
  if (media) {
    Object.defineProperties(media, {
      getUserMedia: { value: denied },
      getDisplayMedia: { value: denied },
      enumerateDevices: { value: async () => [] },
    });
  }
  if (window.Notification) {
    window.Notification = class PreviewNotification {
      static permission = 'denied';
      static requestPermission = async () => 'denied';
      constructor() { throw new DOMException('Preview notifications are disabled', 'NotAllowedError'); }
    };
  }
  if (navigator.serviceWorker) navigator.serviceWorker.register = denied;
  for (const name of ['SpeechRecognition', 'webkitSpeechRecognition', 'RTCPeerConnection', 'webkitRTCPeerConnection']) {
    if (name in window) Object.defineProperty(window, name, { value: undefined });
  }
  const vibrate = navigator.vibrate?.bind(navigator);
  if (vibrate) navigator.vibrate = (pattern) => !labOptions.recording && labOptions.haptics === true && vibrate(pattern);
  window.open = () => null;
  window.addEventListener('click', (event) => {
    const path = event.composedPath();
    if (path.some((target) => target instanceof HTMLInputElement && target.type === 'file' && target.hasAttribute('capture'))) {
      event.preventDefault();
    }
    const link = path.find((target) => target instanceof HTMLAnchorElement && target.hasAttribute('href'));
    if (link) {
      const url = new URL(link.href, origin);
      if (url.origin !== origin && !(link.download && url.protocol === 'blob:')) event.preventDefault();
      if (url.origin === origin && url.pathname === '/') {
        url.searchParams.set('preview', '1');
        link.href = url.href;
      }
    }
  }, true);
  const user = {
    id: accountId,
    displayName: '小满',
    phone: null,
    email: null,
    avatarUrl: null,
    createdAt: localDate(-12, 10),
  };
  const saved = memoryStorage([
    ...(session === 'anonymous' ? [] : [
      ['voicenote:accessToken', previewToken],
      ['voicenote:refreshToken', previewToken],
      ['voicenote:user', JSON.stringify(user)],
    ]),
    ['voicenote:gatewayUrl', socketOrigin],
    ['voicenote:gatewayHttpUrl', origin],
    ...(onboardingDone ? [
      [`v2note:onboarded:${accountId}`, 'true'],
      [`v2note:guide-done:${accountId}`, 'true'],
    ] : []),
    [`v2note:morning_shown:${today}`, '1'],
    [`v2note:evening_shown:${today}`, '1'],
    [`v2note:evening_shown:${yesterday}`, '1'],
    ['config:settings', JSON.stringify(settings)],
  ]);
  Object.defineProperties(window, {
    localStorage: { value: saved },
    sessionStorage: { value: memoryStorage() },
  });
  Object.defineProperty(document, 'cookie', {
    get: () => '',
    set: () => {},
  });

  // Keep the app's offline caches in a separate IndexedDB namespace for the preview.
  const databasePrefix = `interaction-lab-preview:${session}:`;
  const factory = window.indexedDB;
  if (factory) {
    const open = factory.open.bind(factory);
    const remove = factory.deleteDatabase.bind(factory);
    const list = factory.databases?.bind(factory);
    Object.defineProperties(factory, {
      open: { value: (name, ...options) => open(databasePrefix + name, ...options) },
      deleteDatabase: { value: (name) => remove(databasePrefix + name) },
      databases: { value: async () => (await list?.() ?? [])
        .filter(({ name }) => name?.startsWith(databasePrefix))
        .map((database) => ({ ...database, name: database.name.slice(databasePrefix.length) })) },
    });
  }

  function makeRecord(id, title, content, createdAt, tags = []) {
    return {
      id,
      created_at: createdAt,
      status: 'completed',
      source: 'text',
      source_type: 'text',
      notebook: null,
      audio_path: null,
      duration_seconds: null,
      location_text: null,
      transcript: { text: content },
      summary: { title, short_summary: content, long_summary: content },
      tags: tags.map((name) => ({ name })),
    };
  }

  let records = [
    makeRecord('sample-river', '沿河走了二十分钟', '早餐后绕到河边走了一段。风很凉，路上几乎没人。走到桥下时，终于想清楚明天开会要先讲哪件事。\n\n河边的路灯刚熄，水面还留着几块淡黄的反光。桥洞里有人练笛，隔着很远只听得见几个音。走到旧码头，看到早班的船已经解开缆绳，照着往常的时刻慢慢离岸。\n\n想留住这样的早晨。周四也早一点出门，带上小本子，把沿途听到、看到的事情记一两句。然后去图书馆，把借来的两本书还了，再挑一本可以放在桌上慢慢读的。', localDate(0, 8, 40), ['生活', '散步']),
    makeRecord('sample-desk', '给书桌腾出一块空地', '把桌上的旧发票和便签收进抽屉，留了一盏台灯和正在读的书。下班回来坐下来读了十几页，比刷手机轻松。', localDate(-1, 20, 15), ['居家', '阅读']),
    makeRecord('sample-bread', '面包店的最后一只肉桂卷', '傍晚路过街角的面包店，买到最后一只肉桂卷。店员说以后周五会多做一盘，我顺手记下了营业时间。', localDate(-2, 17, 55), ['生活']),
  ];

  function makeTodo(id, fields) {
    return {
      created_at: localDate(0, 8),
      done: false,
      record_id: null,
      scheduled_start: null,
      scheduled_end: null,
      estimated_minutes: null,
      priority: null,
      reminder_at: null,
      reminder_before: null,
      reminder_types: null,
      domain: null,
      impact: null,
      ai_actionable: false,
      ai_action_plan: null,
      level: 0,
      parent_id: null,
      status: 'active',
      goal_id: null,
      subtask_count: 0,
      subtask_done_count: 0,
      goal_title: null,
      ...fields,
      id,
    };
  }

  let todos = [
    makeTodo('sample-library', { text: '去图书馆还书', scheduled_start: localDate(0, 10, 30), estimated_minutes: 30 }),
    makeTodo('sample-review', { text: '整理周会的三条行动项', scheduled_start: localDate(0, 14), estimated_minutes: 25 }),
    makeTodo('sample-groceries', { text: '补一盒牛奶和鸡蛋', scheduled_start: localDate(0, 18, 15), estimated_minutes: 20 }),
  ];

  const goalFields = {
    status: 'active', source: 'manual', wiki_page_id: 'sample-reading',
    created_at: localDate(-7, 8), updated_at: localDate(0, 8),
  };
  const goals = [
    { ...goalFields, id: 'sample-project', parent_id: null, level: 2, title: '整理阅读书单', text: '整理阅读书单' },
    { ...goalFields, id: 'sample-goal', parent_id: 'sample-project', level: 1, title: '每周留半小时阅读', text: '每周留半小时阅读' },
  ];
  for (const [index, goal] of goals.entries()) {
    Object.assign(todos[index], { parent_id: goal.id, goal_id: goal.id, goal_title: goal.title });
  }
  const notebooks = [
    { id: 'sample-notebook', name: '生活日记', description: '日常小事', color: '#9b654b', is_system: false, created_at: localDate(-7, 8) },
  ];
  const diary = {
    id: 'sample-diary', notebook: notebooks[0].name, entry_date: today,
    summary: '沿河走了二十分钟', full_content: '早餐后绕到河边走了一段。风很凉，路上几乎没人。',
    created_at: localDate(0, 8, 40), updated_at: localDate(0, 8, 40),
  };
  const chat = {
    messages: [
      { id: 'sample-chat-1', role: 'user', content: '今天还要做什么？', created_at: localDate(0, 9) },
      { id: 'sample-chat-2', role: 'assistant', content: '可以先去图书馆还书，再整理周会的三条行动项。', created_at: localDate(0, 9, 1) },
    ],
    has_more: false,
  };
  const topics = [
    { wikiPageId: 'sample-life', title: '日常生活', recordCount: 3, activeGoals: [], lastActivity: localDate(0, 8), hasActiveGoal: false, level: 1, parentId: null },
    { wikiPageId: 'sample-reading', title: '阅读笔记', recordCount: 1, activeGoals: [{ id: 'sample-goal', title: goals[1].title }],
      lastActivity: localDate(-1, 20), hasActiveGoal: true, level: 2, parentId: 'sample-life' },
  ];
  const profile = { device_id: accountId, content: '喜欢散步和阅读，习惯把日常想法记下来。', updated_at: localDate(0, 9) };
  const briefing = {
    greeting: '早上好，小满。先给最重要的事留一点时间。',
    today_focus: ['上午去图书馆还书', '午后整理周会的三条行动项'],
    carry_over: ['找出上周阅读时夹在书里的便签'],
    goal_pulse: [{ title: goals[0].title, progress: '已列好第一批书目，下一步是归还读完的两本书' }],
    stats: { yesterday_done: 2, yesterday_total: 3 },
  };
  const evening = {
    headline: '今天的脚步不急，想记下的事都留住了。',
    accomplishments: ['写下了沿河散步的日记', '给本周阅读列好了书单'],
    insight: '把思路写成几条具体的行动，比继续在脑中打转轻松一些。',
    affirmation: '给自己留一点停顿，今天也有实实在在的进展。',
    tomorrow_preview: ['带上便签，补记昨晚读过的章节', '检查周会行动项的负责人'],
    stats: { done: 2, new_records: 1 },
  };
  const reviewSummary = '## 读书和散步\n\n有三条生活记录。散步时想清了周会的重点，晚上留出的二十分钟用来阅读。\n\n### 下一步\n\n把阅读固定在晚饭后，并把周会笔记拆成三条可执行的待办。';
  const reviewDate = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.+)?$/.test(value)) return null;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return null;
    if (value.length === 10) return value;
    const localDateTime = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
    return localDateTime.toISOString().slice(0, 10);
  };
  const makeReview = (period, start, end) => ({
    id: crypto.randomUUID(), period, period_start: start, period_end: end,
    summary: reviewSummary,
    stats: {
      total_records: records.filter(({ created_at }) => created_at.slice(0, 10) >= start && created_at.slice(0, 10) <= end).length,
      total_todos: todos.length, completed_todos: todos.filter(({ done }) => done).length,
    },
    structured_data: null, created_at: new Date().toISOString(),
  });
  const reviews = [makeReview('daily', yesterday, yesterday), makeReview('weekly', localDate(-7, 12).slice(0, 10), yesterday)];
  const feedbackItems = [{
    id: 'sample-feedback', title: '待办编辑建议', description: '希望在编辑页直接推迟到明天。',
    category: 'feature', status: 'awaiting_confirm', close_reason: null, github_issue: null, created_at: localDate(-2, 9),
  }];
  const notifications = [
    { id: 'sample-notice-feedback', type: 'feedback_fixed', title: '待办编辑建议可以确认了', body: '打开我的反馈，确认问题是否已经解决。', read: false, created_at: localDate(0, 9) },
    { id: 'sample-notice-briefing', type: 'morning_briefing', title: '今天的简报已就绪', body: '还书和整理周会行动项是今天的两件重点。', read: false, created_at: localDate(0, 8) },
    { id: 'sample-notice-summary', type: 'evening_summary', title: '昨日回顾', body: '阅读和散步的记录已经整理好了。', read: true, created_at: localDate(-1, 21) },
  ];
  const operations = {
    feedback: {
      byStatus: { received: 1, duplicate: 0, fixing: 0, fixed_pending_release: 0, awaiting_confirm: 0, closed: 0, reopened: 0 },
      totals: { total: 1, inApp: 1, sentry: 0, linkedIssue: 0 },
      recent: [{
        id: 'sample-feedback', title: '待办编辑建议', description: '希望在编辑页直接推迟到明天。',
        source: 'in-app', severity: null, status: 'received', githubIssue: null, createdAt: localDate(0, 9),
      }],
    },
    releases: [],
    metrics: { totalUsers: 1, activeUsers7d: 1, totalRecords: records.length, recordsLast24h: 1 },
  };

  const json = (data, status = 200) => Response.json(data, { status });
  const notFound = () => json({ error: '示例中暂无这项内容' }, 404);
  const readOnly = new Map([
    ['/health', { status: 'ok' }],
    ['/api/v1/auth/me', user],
    ['/api/v1/goals', goals],
    ['/api/v1/tags', [...new Set(records.flatMap((record) => record.tags.map((tag) => tag.name)))].map((name, id) => ({ id, name }))],
    ['/api/v1/topics', topics],
    ['/api/v1/notebooks', notebooks],
    ['/api/v1/chat/history', chat],
    ['/api/v1/intents/pending', []],
    ['/api/v1/notifications', { notifications }],
    ['/api/v1/daily/briefing', briefing],
    ['/api/v1/daily/evening-summary', evening],
    ['/api/v1/reviews', reviews],
    ['/api/v1/feedback/mine', { items: feedbackItems }],
    ['/api/v1/sidebar/my-world', { nodes: [] }],
    ['/api/v1/profile', profile],
    ['/api/v1/ops/overview', operations],
    ['/api/v1/wiki/sidebar', {
      pages: topics.map((topic) => ({
        ...topic, id: topic.wikiPageId, createdBy: accountId, pageType: 'topic', updatedAt: topic.lastActivity,
      })),
      inboxCount: records.length, pendingSuggestionCount: 0,
    }],
    ['/api/v1/wiki/suggestions', { suggestions: [] }],
    ['/api/v1/sync/pull', { records: [], cursor: null }],
  ]);

  async function mockGateway(request, url) {
    const { pathname, searchParams } = url;
    const method = request.method;
    if (method === 'GET' && readOnly.has(pathname)) return json(readOnly.get(pathname));
    if (method === 'GET' && pathname === '/api/v1/report') {
      const requested = searchParams.get('mode');
      const hour = new Date().getHours();
      const morning = requested === 'morning' || (requested !== 'evening' && hour >= 6 && hour < 14);
      return json(morning ? { ...briefing, mode: 'morning' } : { ...evening, mode: 'evening' });
    }
    if (method === 'POST' && pathname === '/api/v1/reviews/generate') {
      const fields = await request.json();
      const { period } = fields;
      const start = reviewDate(fields.start);
      const end = reviewDate(fields.end);
      if (!['daily', 'weekly', 'monthly', 'yearly'].includes(period) || !start || !end || start > end) {
        return json({ error: '请选择有效的复盘日期' }, 400);
      }
      const review = makeReview(period, start, end);
      const existing = reviews.findIndex((item) => item.period === period && item.period_start === start && item.period_end === end);
      if (existing >= 0) reviews.splice(existing, 1);
      reviews.unshift(review);
      return json(review);
    }
    if (method === 'POST' && pathname === '/api/v1/feedback') {
      const { description, category } = await request.json();
      if (typeof description !== 'string' || description.trim().length < 5) return json({ error: '请输入至少 5 个字的描述' }, 400);
      feedbackItems.unshift({
        id: crypto.randomUUID(), title: null, description: description.trim(),
        category, status: 'received', close_reason: null, github_issue: null, created_at: new Date().toISOString(),
      });
      return json({ status: 'received', message: '已保存到本次预览的反馈列表' }, 201);
    }
    const confirmFeedback = pathname.match(/^\/api\/v1\/feedback\/([^/]+)\/confirm$/);
    if (method === 'POST' && confirmFeedback) {
      const item = feedbackItems.find(({ id }) => id === confirmFeedback[1]);
      if (!item) return notFound();
      const { resolved } = await request.json();
      if (typeof resolved !== 'boolean') return json({ error: '请选择是否已解决' }, 400);
      item.status = resolved ? 'closed' : 'reopened';
      item.close_reason = resolved ? 'user_confirmed' : null;
      return json({ status: item.status });
    }
    if (method === 'POST' && (pathname.startsWith('/api/v1/events/') || pathname === '/api/v1/auth/logout')) return json({ ok: true });
    if (method === 'GET' && pathname === '/api/v1/onboarding/status') return json({ done: onboardingDone });
    if (method === 'POST' && pathname === '/api/v1/onboarding/chat') {
      onboardingDone = true;
      return json({ done: true });
    }
    if (method === 'POST' && ['/api/v1/auth/login', '/api/v1/auth/register', '/api/v1/auth/refresh'].includes(pathname)) {
      return json({ user, accessToken: previewToken, refreshToken: previewToken });
    }
    if (method === 'POST' && pathname === '/api/v1/auth/send-email-code') return json({ ok: true, expiresIn: 300 });
    if (method === 'POST' && pathname === '/api/v1/auth/verify-email-code') return json({ verificationToken: previewToken });
    if (method === 'POST' && pathname === '/api/v1/auth/reset-password') return json({ ok: true });

    if (pathname === '/api/v1/settings' || pathname === '/api/v1/user/settings') {
      if (method !== 'GET') settings = { ...settings, ...await request.json() };
      return json(settings);
    }
    if (method === 'DELETE' && pathname === '/api/v1/chat/history') {
      chat.messages = [];
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && pathname === '/api/v1/chat/decision') {
      return json({ answer: '可以把较短的待办安排在上午，留出下午整理笔记。' });
    }
    if (method === 'PATCH' && pathname === '/api/v1/profile') {
      const { content } = await request.json();
      if (typeof content === 'string') profile.content = content;
      return json(profile);
    }
    if (method === 'GET' && /^\/api\/v1\/topics\/sample-(life|reading)\/lifecycle$/.test(pathname)) {
      return json({ now: todos, growing: [], seeds: [{ id: diary.id, content: diary.summary, type: 'section' }], harvest: [] });
    }
    if (method === 'GET' && pathname.startsWith('/api/v1/diary/')) {
      const segments = pathname.split('/').slice(4);
      return json(segments.length > 1 ? { ...diary, entry_date: segments[1] } : [diary]);
    }
    const goalRoute = pathname.match(/^\/api\/v1\/goals\/([^/]+)(?:\/(todos|health|timeline|progress))?$/);
    if (goalRoute) {
      const goal = goals.find((entry) => entry.id === goalRoute[1]);
      if (!goal) return notFound();
      if (method === 'GET') {
        const childGoals = goals.filter(({ parent_id }) => parent_id === goal.id);
        const goalTodos = todos.filter(({ goal_id }) => goal_id === goal.id || childGoals.some(({ id }) => id === goal_id));
        const completed = goalTodos.filter(({ done }) => done).length;
        const percent = goalTodos.length ? Math.round(100 * completed / goalTodos.length) : 0;
        switch (goalRoute[2]) {
          case 'todos': return json(goalTodos.filter(({ goal_id }) => goal_id === goal.id));
          case 'health': return json({ direction: 3, resource: 4, path: 2, drive: 3 });
          case 'timeline': return json([{ id: 'sample-goal-event', type: 'note', text: '写下第一份阅读计划', date: localDate(-1, 18) }]);
          case 'progress': return json({
            children: childGoals.map((child) => ({ ...child, totalTodos: goalTodos.length, completedTodos: completed, completionPercent: percent })),
            totalTodos: goalTodos.length, completedTodos: completed, overallPercent: percent,
          });
          default: return json(goal);
        }
      }
      if (method === 'PATCH' && !goalRoute[2]) {
        Object.assign(goal, await request.json(), { id: goal.id });
        return json(goal);
      }
    }

    if (pathname === '/api/v1/todos') {
      if (method === 'GET') return json(todos);
      if (method === 'POST') {
        const todo = makeTodo(crypto.randomUUID(), await request.json());
        todos.push(todo);
        return json({ id: todo.id }, 201);
      }
    }
    if (pathname.startsWith('/api/v1/todos/')) {
      const todo = todos.find(({ id }) => pathname === `/api/v1/todos/${id}`);
      if (!todo) return notFound();
      if (method === 'GET') return json(todo);
      if (method === 'PATCH') {
        const fields = await request.json();
        Object.assign(todo, fields, { id: todo.id });
        return json(todo);
      }
      if (method === 'DELETE') {
        todos = todos.filter((item) => item !== todo);
        return new Response(null, { status: 204 });
      }
    }

    if (pathname === '/api/v1/records') {
      if (method === 'GET') {
        const notebook = searchParams.get('notebook');
        const offset = Number(searchParams.get('offset')) || 0;
        const limit = Number(searchParams.get('limit')) || records.length;
        const matching = notebook ? records.filter((record) => record.notebook === notebook) : records;
        return json(matching.slice(offset, offset + limit));
      }
      if (method === 'DELETE') {
        const { ids = [] } = await request.json();
        const before = records.length;
        records = records.filter((record) => !ids.includes(record.id));
        return json({ deleted: before - records.length });
      }
    }
    if (pathname === '/api/v1/records/search' && method === 'GET') {
      const query = searchParams.get('q') ?? '';
      return json(records.filter((record) => record.transcript.text.includes(query) || record.summary.title.includes(query)));
    }
    if (pathname === '/api/v1/records/manual' && method === 'POST') {
      const { content, tags = [], notebook = null } = await request.json();
      if (typeof content !== 'string' || !content.trim()) return json({ error: '请输入日记内容' }, 400);
      const record = makeRecord(crypto.randomUUID(), content.slice(0, 28), content, new Date().toISOString(), tags);
      record.notebook = notebook;
      records.unshift(record);
      return json({ id: record.id }, 201);
    }
    if (pathname === '/api/v1/ingest' && method === 'POST') {
      const { content, dryRun } = await request.json();
      const text = typeof content === 'string' ? content.trim() : '实验室预览';
      const record = makeRecord(crypto.randomUUID(), text.slice(0, 28), text, localDate(0, 12));
      if (!dryRun) records.unshift(record);
      return json({ id: record.id, recordId: record.id, title: record.summary.title, preview: text, description: text });
    }
    const recordRoute = pathname.match(/^\/api\/v1\/records\/([^/]+)(?:\/(related|strikes))?$/);
    if (recordRoute) {
      const record = records.find(({ id }) => id === recordRoute[1]);
      if (!record) return notFound();
      if (method === 'GET' && recordRoute[2] === 'related') return json({ related: [] });
      if (method === 'GET' && recordRoute[2] === 'strikes') return json([]);
      if (method === 'GET') return json(record);
      if (method === 'PATCH' && !recordRoute[2]) {
        const { short_summary } = await request.json();
        if (typeof short_summary === 'string') record.summary.short_summary = short_summary;
        return json(record);
      }
    }
    return notFound();
  }

  const fetchStatic = window.fetch.bind(window);
  window.fetch = async (input, options) => {
    const request = new Request(input, options);
    const url = new URL(request.url);
    if (url.origin !== origin) throw new TypeError('原版预览只读取本机资源');
    request.signal.throwIfAborted();
    if (url.pathname === '/health' || url.pathname.startsWith('/api/')) return mockGateway(request, url);
    return fetchStatic(request, { credentials: 'omit' });
  };

  class PreviewWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = PreviewWebSocket.CONNECTING;

    constructor(address) {
      super();
      this.url = new URL(address).href;
      if (new URL(this.url).origin !== socketOrigin) throw new TypeError('原版预览只使用本机连接');
      queueMicrotask(() => {
        if (this.readyState !== PreviewWebSocket.CONNECTING) return;
        this.readyState = PreviewWebSocket.OPEN;
        this.emit(new Event('open'));
      });
    }

    emit(event) {
      this.dispatchEvent(event);
      this[`on${event.type}`]?.(event);
    }

    send(data) {
      if (typeof data !== 'string') return;
      const message = JSON.parse(data);
      const deliver = (packet, delay = 0) => setTimeout(() => {
        if (this.readyState === PreviewWebSocket.OPEN) {
          this.emit(new MessageEvent('message', { data: JSON.stringify(packet) }));
        }
      }, delay);
      if (message.type === 'ping') {
        deliver({ type: 'pong' });
      }
      const sendReply = (reply, clientId) => {
        // Leave the original chat view a render between the streamed text and completion.
        deliver({ type: 'chat.chunk', payload: { text: reply, client_id: clientId } }, 20);
        deliver({ type: 'chat.done', payload: { full_text: reply, client_id: clientId } }, 90);
      };
      if (message.type === 'chat.start') this.chatMode = message.payload?.mode;
      if (message.type === 'chat.user' || message.type === 'chat.message') {
        const { client_id, text, content } = message.payload ?? {};
        const reply = this.chatMode === 'insight'
          ? '从这几条记录看，散步给了你整理思路的时间。回想一下：是在放下手机之后，还是走到桥下时，你才想清周会要先讲哪件事？'
          : '可以先给眼下最重要的一件事留出二十分钟，再回来看这份清单。';
        const created_at = new Date().toISOString();
        chat.messages.push(
          { id: client_id ?? crypto.randomUUID(), role: 'user', content: text ?? content ?? '', created_at },
          { id: crypto.randomUUID(), role: 'assistant', content: reply, created_at },
        );
        sendReply(reply, client_id);
      }
    }

    close() {
      if (this.readyState === PreviewWebSocket.CLOSED) return;
      this.readyState = PreviewWebSocket.CLOSED;
      queueMicrotask(() => this.emit(new CloseEvent('close', { code: 1000, wasClean: true })));
    }
  }

  window.WebSocket = PreviewWebSocket;
})();
