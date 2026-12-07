'use strict';
/**
 * 托盘弹窗渲染：按配置快照画 switch，pending 项保留本地乐观值直到权威快照回来。
 * @module dsh-pet/runtime/electron-helper/tray-menu-page
 */
(() => {
  const bridge = window.trayMenu;
  if (!bridge) return;

  const list = document.getElementById('list');
  const quitSlot = document.getElementById('quit-slot');
  const toast = document.getElementById('toast');
  const pending = new Set();
  const optimistic = new Map();
  let snapshot = null;
  let toastTimer = null;

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('show');
      toastTimer = null;
    }, 3500);
  }

  function makeRow({ key, label, checked, onToggle }) {
    const row = document.createElement('label');
    row.className = 'row';
    const text = document.createElement('span');
    text.className = 'name';
    text.textContent = label;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'switch-input';
    input.setAttribute('aria-label', label);
    const slider = document.createElement('span');
    slider.className = 'switch';
    const waiting = pending.has(key);
    input.checked = waiting ? optimistic.get(key) === true : !!checked;
    input.disabled = waiting;
    input.addEventListener('change', () => {
      if (pending.has(key)) return;
      pending.add(key);
      optimistic.set(key, input.checked);
      input.disabled = true;
      Promise.resolve(onToggle(input.checked))
        .then((result) => {
          if (!result || result.ok === false) showToast('切换失败，状态已恢复');
        })
        .catch(() => showToast('切换失败，状态已恢复'))
        .finally(() => {
          pending.delete(key);
          optimistic.delete(key);
          render(snapshot);
        });
    });
    row.append(text, input, slider);
    return row;
  }

  function render(state) {
    if (state) snapshot = state;
    if (!snapshot) return;
    list.replaceChildren();
    for (const pet of snapshot.pets) {
      list.append(
        makeRow({
          key: 'pet:' + pet.id,
          // 托盘只表达“桌面显示”这一动作，多宠物也统一用这个文案
          label: '显示桌宠',
          checked: pet.on,
          onToggle: () => bridge.togglePet(pet.id),
        }),
      );
    }
    const sep = document.createElement('div');
    sep.className = 'sep';
    list.append(sep);
    list.append(
      makeRow({
        key: 'obs',
        label: '窗口模式',
        checked: snapshot.obsCapture,
        onToggle: () => bridge.toggleObs(),
      }),
    );
    quitSlot.replaceChildren();
    if (snapshot.canQuit) {
      const quit = document.createElement('button');
      quit.className = 'quit';
      quit.type = 'button';
      quit.textContent = '退出';
      quit.addEventListener('click', () => bridge.quit());
      quitSlot.append(quit);
    }
  }

  document.getElementById('close').addEventListener('click', () => bridge.close());
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') bridge.close();
  });
  bridge.onState(render);
  Promise.resolve(bridge.getState())
    .then(render)
    .catch(() => showToast('读取配置失败'));
})();
