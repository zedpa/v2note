const delay = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

function visible(document, selector, text) {
  return [...document.querySelectorAll(selector)].find((element) =>
    element.getClientRects().length && (!text || element.textContent.trim() === text));
}

function click(element) {
  if (!element) return false;
  element.click();
  return true;
}

function buttonWithLabel(document, text) {
  return [...document.querySelectorAll('button')].find((button) =>
    button.getClientRects().length && [...button.querySelectorAll('span')].some((span) => span.textContent.trim() === text));
}

export async function jumpToScene(frame, jump, signal) {
  if (!jump) return true;
  const until = performance.now() + 6500;
  let todoRequested = false;
  let parentOpened = false;
  let projectRequested = false;
  let noteAttempted = false;
  while (!signal.aborted && performance.now() < until) {
    try {
      const target = frame.contentWindow;
      const document = target.document;
      const command = jump === 'diary' ? 'timeline' : jump;
      if (target.__labOpenOverlay?.(command) === true) return true;
      if (jump.startsWith('todo-') && !todoRequested) {
        todoRequested = target.__labOpenOverlay?.('todo') === true;
      }
      const todo = visible(document, '[data-guide="tab-todo"]');
      const timeView = visible(document, '[data-testid="time-view"]');
      const ready = document.readyState === 'complete' && (window.location.origin === target.location.origin);
      if (ready && jump.startsWith('todo-') && todo) {
        if (todo.getAttribute('aria-selected') !== 'true') {
          click(todo);
        } else if (jump === 'todo-project' || jump === 'todo-project-detail') {
          if (jump === 'todo-project-detail' && click(visible(document, '[data-testid="project-card"] > button'))) return true;
          if (!projectRequested && click(visible(document, 'button', '项目视图'))) {
            if (jump === 'todo-project') return true;
            projectRequested = true;
          } else if (!projectRequested) {
            click(todo);
          }
        } else if (timeView) {
          if (jump === 'todo-date') return true;
          if (jump === 'todo-calendar' && click(visible(document, '[data-testid="calendar-toggle"]'))) return true;
          if (jump === 'todo-create' && click(visible(document, '[data-testid="add-task-row"], [data-testid^="time-block-"] button.border-dashed'))) return true;
          if (jump === 'todo-edit' && click(visible(document, '[data-testid="task-item"] [data-testid="task-checkbox"] + div'))) return true;
        }
      }
      if (ready && jump === 'sidebar' && click(visible(document, 'button[aria-label="打开侧边栏"]'))) return true;
      if (ready && jump === 'search' && click(visible(document, 'button[aria-label="搜索"]'))) return true;
      if (ready && jump === 'chat' && click(visible(document, 'button[aria-label="AI 聊天"]'))) return true;
      if (ready && jump === 'diary' && click(visible(document, 'button[role="tab"]', '日记'))) return true;
      if (ready && jump === 'capture-text-input') {
        const input = visible(document, 'textarea');
        if (input) {
          input.scrollIntoView({ block: 'nearest' });
          input.focus({ preventScroll: true });
          return true;
        }
      }
      if (ready && jump === 'diary-detail') {
        if (!parentOpened) parentOpened = target.__labOpenOverlay?.('timeline') === true;
        if (visible(document, '[data-testid="timeline-card"] [data-testid="collapse-button"]')) return true;
        const card = visible(document, '[data-testid="timeline-card"]');
        if (card && parentOpened && !noteAttempted) {
          card.dispatchEvent(new target.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
          card.dispatchEvent(new target.PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }));
          noteAttempted = true;
        }
      }
      if (ready && ['account-name', 'account-email', 'settings-feedback'].includes(jump)) {
        const parent = jump === 'settings-feedback' ? 'settings' : 'user-settings';
        if (!parentOpened) parentOpened = target.__labOpenOverlay?.(parent) === true;
        const label = { 'account-name': '昵称', 'account-email': '邮箱', 'settings-feedback': '意见反馈' }[jump];
        if (click(buttonWithLabel(document, label))) return true;
      }
      if (ready && jump === 'fab') {
        const fab = visible(document, '[data-guide="fab"]');
        if (fab) {
          fab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          return true;
        }
      }
    } catch {
      // Embedded navigation may replace the document before the next attempt.
    }
    await delay(180);
  }
  return false;
}
