// ============================================================
// AgentPet Control Panel — Web Version
// Communicates with the Electron main process via REST API.
// ============================================================

const API_BASE = 'http://localhost:9527';

async function api(method: string, path: string, body?: any): Promise<any> {
  const opts: RequestInit = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (body !== undefined) {
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(API_BASE + path, opts);
  return res.json();
}

// ============================================================
// State
// ============================================================
let pets: any[] = [];
let models: { name: string; path: string }[] = [];
let activePetId: string = '';

// ---- Mouse config state ----
let mouseMotionGroups: Record<string, string[]> = {};
let currentMousePetId: string = '';

// ---- Motion descriptions state ----
let motionDescList: any[] = [];

// ============================================================
// Tab switching
// ============================================================
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => {
      p.classList.remove('active');
      // Reset inline display for flex panels
      (p as HTMLElement).style.display = '';
    });
    tab.classList.add('active');
    const panel = document.getElementById('panel-' + (tab as HTMLElement).dataset.panel);
    if (panel) {
      panel.classList.add('active');
      // Chat panel uses flex layout
      if (panel.dataset.flex) {
        panel.style.display = 'flex';
        panel.style.flexDirection = 'row';
        panel.style.height = '100%';
        panel.style.gap = '0';
        panel.style.padding = '0';
      }
    }
    if ((tab as HTMLElement).dataset.panel === 'appearance') refreshModels();
    if ((tab as HTMLElement).dataset.panel === 'chat') renderContactList();
    if ((tab as HTMLElement).dataset.panel === 'settings') { loadMouseConfig(); loadMotionDescriptions(); }
  });
});

// ============================================================
// Data loading
// ============================================================
async function loadPets() {
  pets = await api('GET', '/api/pets');
  renderPetList();
  updatePetSelects();
  renderContactList();
}

async function loadModels() {
  try {
    models = await api('GET', '/api/models');
    renderModelSelect();
  } catch (e) {
    models = [];
  }
}

async function loadLLMConfig() {
  try {
    const cfg = await api('GET', '/api/config/llm');
    if (cfg) {
      (document.getElementById('llm-provider') as HTMLSelectElement).value = cfg.provider || 'deepseek';
      (document.getElementById('llm-model') as HTMLInputElement).value = cfg.model || 'deepseek-chat';
      (document.getElementById('llm-apikey') as HTMLInputElement).value = cfg.apiKey || '';
    }
  } catch (e) { /* ignore */ }
}

// ============================================================
// Pet list rendering
// ============================================================
function renderPetList() {
  const el = document.getElementById('pet-list')!;
  if (pets.length === 0) {
    el.innerHTML = '<div style="color:var(--text2);font-size:12px;">暂无宠物</div>';
    return;
  }
  el.innerHTML = pets.map(p => `
    <div class="pet-item">
      <div class="pet-dot ${p.state === 'executing' ? 'busy' : 'idle'}"></div>
      <div class="spacer">
        <div class="pet-name">${esc(p.name)}</div>
        <div class="pet-role">${esc(p.role)} · ${esc(p.state)}</div>
      </div>
      <button class="btn-ghost btn-xs" onclick="focusPet('${esc(p.petId)}')">聚焦</button>
      <button class="btn-accent btn-xs" onclick="destroyPet('${esc(p.petId)}')">删除</button>
    </div>
  `).join('');
}

function updatePetSelects() {
  const selects = ['appearance-pet-select', 'mouse-pet-select', 'motion-desc-pet-select'];
  for (const id of selects) {
    const sel = document.getElementById(id) as HTMLSelectElement;
    if (!sel) continue;
    const current = sel.value;
    sel.innerHTML = '<option value="">-- 选择宠物 --</option>' +
      pets.map(p => `<option value="${escAttr(p.petId)}">${esc(p.name)} (${esc(p.role)})</option>`).join('');
    if (current && pets.find(p => p.petId === current)) sel.value = current;
    else if (pets.length > 0) sel.value = pets[0].petId;
  }
  if (pets.length > 0 && !activePetId) {
    activePetId = pets[0].petId;
    (document.getElementById('appearance-pet-select') as HTMLSelectElement).value = activePetId;
    onAppearancePetChange();
  }
}

function renderModelSelect() {
  const sel = document.getElementById('model-select') as HTMLSelectElement;
  sel.innerHTML = '<option value="">-- 选择模型 --</option>' +
    models.map(m => `<option value="${esc(m.path)}">${esc(m.name)}</option>`).join('');
}

// ============================================================
// Pet actions
// ============================================================
async function createPet(role: string) {
  try {
    await api('POST', '/api/pets', { role });
    await loadPets();
  } catch (e: any) {
    alert('创建失败: ' + e.message);
  }
}

async function destroyPet(petId: string) {
  if (!confirm('确定删除这只宠物？')) return;
  await api('DELETE', '/api/pets/' + encodeURIComponent(petId));
  if (activePetId === petId) activePetId = '';
  await loadPets();
}

async function focusPet(petId: string) {
  await api('POST', '/api/pets/' + encodeURIComponent(petId) + '/focus');
}

async function layout(type: string) {
  if (type === 'row') await api('POST', '/api/layout/row');
  else if (type === 'aggregate') await api('POST', '/api/layout/aggregate', { cx: 500, cy: 300 });
  else if (type === 'scatter') await api('POST', '/api/layout/scatter');
}

// ============================================================
// Appearance — size
// ============================================================
function onAppearancePetChange() {
  activePetId = (document.getElementById('appearance-pet-select') as HTMLSelectElement).value;
  if (activePetId) loadPetSize();
}

async function loadPetSize() {
  if (!activePetId) return;
  const bounds = await api('GET', '/api/pets/' + encodeURIComponent(activePetId) + '/bounds');
  if (bounds) {
    (document.getElementById('size-w') as HTMLInputElement).value = String(bounds.width);
    (document.getElementById('size-h') as HTMLInputElement).value = String(bounds.height);
    (document.getElementById('size-w-val')!).textContent = String(bounds.width);
    (document.getElementById('size-h-val')!).textContent = String(bounds.height);
  }
}

function onSizeChange() {
  const w = (document.getElementById('size-w') as HTMLInputElement).value;
  const h = (document.getElementById('size-h') as HTMLInputElement).value;
  (document.getElementById('size-w-val')!).textContent = w;
  (document.getElementById('size-h-val')!).textContent = h;
}

async function applySize() {
  if (!activePetId) return;
  const w = parseInt((document.getElementById('size-w') as HTMLInputElement).value);
  const h = parseInt((document.getElementById('size-h') as HTMLInputElement).value);
  await api('POST', '/api/pets/' + encodeURIComponent(activePetId) + '/resize', { width: w, height: h });
}

function resetSize() {
  (document.getElementById('size-w') as HTMLInputElement).value = '280';
  (document.getElementById('size-h') as HTMLInputElement).value = '350';
  (document.getElementById('size-w-val')!).textContent = '280';
  (document.getElementById('size-h-val')!).textContent = '350';
}

// ============================================================
// Appearance — model
// ============================================================
async function refreshModels() {
  try {
    models = await api('GET', '/api/models');
    renderModelSelect();
  } catch (e) { /* ignore */ }
}

function onModelSelect() {
  const modelPath = (document.getElementById('model-select') as HTMLSelectElement).value;
  const model = models.find(m => m.path === modelPath);
  (document.getElementById('model-info')!).textContent = model ? `路径: ${model.path}` : '';
}

async function applyModel() {
  if (!activePetId) return alert('请先选择宠物');
  const modelPath = (document.getElementById('model-select') as HTMLSelectElement).value;
  if (!modelPath) return alert('请选择模型');
  try {
    await api('POST', '/api/pets/' + encodeURIComponent(activePetId) + '/model', { path: modelPath });
  } catch (e: any) {
    alert('切换失败: ' + e.message);
  }
}

// ============================================================
// Chat — QQ/WeChat style: contact list left, dialog right
// ============================================================

// Per-pet chat history: Map<petId, {role,text,time}[]>
const chatHistory: Map<string, { role: string; text: string; time: number }[]> = new Map();
let activeChatPetId: string = '';

/** Get pet avatar color by role */
function getRoleColor(role: string): string {
  switch (role) {
    case 'companion': return '#ff9966';
    case 'assistant': return '#42a5f5';
    case 'butler': return '#78909c';
    case 'researcher': return '#ab47bc';
    case 'cheerleader': return '#ef5350';
    default: return '#ff9966';
  }
}

/** Get initials from pet name */
function getInitials(name: string): string {
  return name.slice(0, 2);
}

function renderContactList() {
  const el = document.getElementById('chat-contact-list')!;
  if (pets.length === 0) {
    el.innerHTML = '<div style="color:var(--text2);font-size:12px;text-align:center;padding:20px;">暂无宠物</div>';
    return;
  }
  el.innerHTML = pets.map(p => {
    const lastMsg = chatHistory.get(p.petId)?.slice(-1)[0];
    const preview = lastMsg ? lastMsg.text.slice(0, 30) + (lastMsg.text.length > 30 ? '...' : '') : '点击开始聊天';
    const timeStr = lastMsg ? formatChatTime(lastMsg.time) : '';
    const activeClass = p.petId === activeChatPetId ? ' active' : '';
    return `
      <div class="contact-item${activeClass}" onclick="selectChatContact('${escAttr(p.petId)}')">
        <div class="contact-avatar" style="background:${getRoleColor(p.role)};">${esc(getInitials(p.name))}</div>
        <div class="contact-info">
          <div class="contact-name">${esc(p.name)}</div>
          <div class="contact-preview">${esc(preview)}</div>
        </div>
        ${timeStr ? `<div class="contact-time">${esc(timeStr)}</div>` : ''}
      </div>
    `;
  }).join('');
}

function formatChatTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
  }
  return (d.getMonth() + 1) + '/' + d.getDate();
}

async function selectChatContact(petId: string) {
  activeChatPetId = petId;
  const pet = pets.find(p => p.petId === petId);
  if (!pet) return;

  // Update contact list highlighting
  renderContactList();

  // Show dialog
  document.getElementById('chat-dialog-placeholder')!.style.display = 'none';
  document.getElementById('chat-dialog-content')!.style.display = 'flex';
  document.getElementById('chat-dialog-header')!.textContent = pet.name + ' (' + pet.role + ')';

  // Load shared history from server
  try {
    const serverMsgs = await api('GET', '/api/pets/' + encodeURIComponent(petId) + '/chat/history');
    if (serverMsgs && serverMsgs.length > 0) {
      const entries = serverMsgs.map((m: any) => ({ role: m.role, text: m.content, time: m.timestamp }));
      chatHistory.set(petId, entries);
    }
  } catch (_) { /* ignore */ }

  // Render messages
  const msgs = chatHistory.get(petId) || [];
  const msgEl = document.getElementById('chat-dialog-messages')!;
  if (msgs.length === 0) {
    msgEl.innerHTML = '<div style="color:var(--text2);font-size:12px;text-align:center;padding:20px;">开始和 ' + esc(pet.name) + ' 聊天吧</div>';
  } else {
    msgEl.innerHTML = msgs.map(m =>
      '<div class="chat-msg-dialog ' + m.role + '">' + esc(m.text) + '</div>'
    ).join('');
  }
  msgEl.scrollTop = msgEl.scrollHeight;

  // Focus input
  (document.getElementById('chat-dialog-input') as HTMLInputElement).focus();
}

async function sendChatDialog() {
  if (!activeChatPetId) return;
  const input = document.getElementById('chat-dialog-input') as HTMLInputElement;
  const msg = input.value.trim();
  if (!msg) return;

  // Append user message
  appendDialogMessage('user', msg);
  input.value = '';

  // Send to pet
  try {
    const res = await api('POST', '/api/pets/' + encodeURIComponent(activeChatPetId) + '/chat', { message: msg });
    appendDialogMessage('pet', res.text || '(无回复)');
  } catch (e: any) {
    appendDialogMessage('pet', '错误: ' + e.message);
  }
}

function appendDialogMessage(role: string, text: string) {
  // Store in history
  if (!chatHistory.has(activeChatPetId)) chatHistory.set(activeChatPetId, []);
  chatHistory.get(activeChatPetId)!.push({ role, text, time: Date.now() });

  // Update dialog if visible
  const msgEl = document.getElementById('chat-dialog-messages');
  if (msgEl) {
    // Remove placeholder if present
    const ph = msgEl.querySelector('div:first-child');
    if (ph && ph.textContent?.startsWith('开始和')) ph.remove();

    const div = document.createElement('div');
    div.className = 'chat-msg-dialog ' + role;
    div.textContent = text;
    msgEl.appendChild(div);
    msgEl.scrollTop = msgEl.scrollHeight;
  }

  // Update contact list preview
  renderContactList();
}

// ============================================================
// Settings — LLM & Coordinator
// ============================================================
async function saveLLM() {
  const provider = (document.getElementById('llm-provider') as HTMLSelectElement).value;
  const model = (document.getElementById('llm-model') as HTMLInputElement).value;
  const apiKey = (document.getElementById('llm-apikey') as HTMLInputElement).value;
  try {
    await api('POST', '/api/config/llm', { provider, model, apiKey });
    const status = document.getElementById('save-status')!;
    status.style.display = 'inline';
    setTimeout(() => { status.style.display = 'none'; }, 2000);
  } catch (e: any) {
    alert('保存失败: ' + e.message);
  }
}

async function applyStrategy() {
  const strategy = (document.getElementById('coord-strategy') as HTMLSelectElement).value;
  await api('POST', '/api/coordinator/strategy', { strategy });
}

// ============================================================
// Settings — Mouse Interaction Config
// ============================================================

function onMousePetChange() {
  const petId = (document.getElementById('mouse-pet-select') as HTMLSelectElement).value;
  if (petId) loadMouseMotions();
}

async function loadMouseConfig() {
  // Load saved mouse config
  try {
    const cfg = await api('GET', '/api/config/mouse');
    if (cfg) setMouseConfigUI(cfg);
  } catch (e: any) { /* ignore */ }
  // Auto-load motions if a pet is available
  const petId = (document.getElementById('mouse-pet-select') as HTMLSelectElement).value;
  if (petId) loadMouseMotions();
}

async function loadMouseMotions() {
  const sel = document.getElementById('mouse-pet-select') as HTMLSelectElement;
  if (!sel.value && pets.length > 0) sel.value = pets[0].petId;
  const petId = sel.value;
  if (!petId) return;

  try {
    const data = await api('GET', '/api/pets/' + encodeURIComponent(petId) + '/motions');
    if (data.error) {
      document.getElementById('mouse-model-info')!.textContent = '扫描失败: ' + data.error;
      return;
    }

    mouseMotionGroups = data.groups || {};
    currentMousePetId = petId;

    const info = document.getElementById('mouse-model-info')!;
    const groupNames = Object.keys(mouseMotionGroups);
    if (groupNames.length === 0) {
      info.textContent = '模型: ' + (data.modelName || '未知') + ' | 未找到动作组';
    } else {
      info.textContent = '模型: ' + (data.modelName || '未知') +
        ' | 动作组 (' + groupNames.length + '): ' + groupNames.map(g => g || '(default)').join(', ');
    }

    populateClickMotionDropdown();
    // Re-apply current config so the dropdown selects the right motion
    const cfg = await api('GET', '/api/config/mouse');
    if (cfg) setMouseConfigUI(cfg);
  } catch (e: any) {
    document.getElementById('mouse-model-info')!.textContent = '加载失败: ' + e.message;
  }
}

function populateClickMotionDropdown() {
  const sel = document.getElementById('click-motion') as HTMLSelectElement;
  const prev = sel.value;
  const groupNames = Object.keys(mouseMotionGroups);

  if (groupNames.length === 0) {
    sel.innerHTML = '<option value="">(无可用动作 — 请点刷新)</option>';
    return;
  }
  sel.innerHTML = '<option value="">-- 选择动作 --</option>';

  for (const group of groupNames) {
    const displayName = group === '' ? '(default)' : group;
    for (let i = 0; i < mouseMotionGroups[group].length; i++) {
      const file = mouseMotionGroups[group][i];
      const fileName = file.replace(/^.*[\\/]/, '');
      const motionKey = group ? (group + ':' + i) : (':' + i);
      sel.innerHTML += '<option value="' + escAttr(motionKey) + '">' +
        esc(displayName) + ' [' + i + '] ' + esc(fileName) + '</option>';
    }
  }

  if (prev && Array.from(sel.options).some(o => o.value === prev)) {
    sel.value = prev;
  }
}

function setMouseConfigUI(cfg: any) {
  const action = cfg.click;
  if (!action) return;
  (document.getElementById('click-type') as HTMLSelectElement).value = action.type || 'none';
  const motionSel = document.getElementById('click-motion') as HTMLSelectElement;
  if (action.motionName) {
    if (Array.from(motionSel.options).some(o => o.value === action.motionName)) {
      motionSel.value = action.motionName;
    } else {
      const matched = findMotionInGroups(action.motionName);
      if (matched) motionSel.value = matched;
    }
  }
}

function findMotionInGroups(name: string): string | null {
  const lower = name.toLowerCase();
  for (const group of Object.keys(mouseMotionGroups)) {
    if (group.toLowerCase() === lower) return group + ':0';
  }
  for (const group of Object.keys(mouseMotionGroups)) {
    for (let i = 0; i < mouseMotionGroups[group].length; i++) {
      const fileName = mouseMotionGroups[group][i].replace(/^.*[\\/]/, '').toLowerCase();
      if (fileName.includes(lower) || lower.includes(fileName.replace('.motion3.json', ''))) {
        return group + ':' + i;
      }
    }
  }
  const defaultGroup = mouseMotionGroups[''] ? '' : Object.keys(mouseMotionGroups)[0];
  if (defaultGroup !== undefined && mouseMotionGroups[defaultGroup]?.length > 0) {
    return defaultGroup + ':0';
  }
  return null;
}

function onMouseConfigChange() { /* marks dirty */ }

async function saveMouseConfig() {
  // Load current full config first, then only update the click part
  // so doubleClick/rightClick settings are preserved.
  let cfg: any;
  try {
    cfg = await api('GET', '/api/config/mouse');
  } catch (_) { /* use defaults */ }
  if (!cfg) cfg = { doubleClick: { type: 'chat' }, rightClick: { type: 'contextMenu' } };

  cfg.click = {
    type: (document.getElementById('click-type') as HTMLSelectElement).value,
    motionName: (document.getElementById('click-motion') as HTMLSelectElement).value || undefined,
  };

  try {
    const res = await api('POST', '/api/config/mouse', cfg);
    const el = document.getElementById('mouse-save-status')!;
    el.style.display = 'inline';
    el.textContent = '已保存 (已推送到 ' + (res.broadcastTo || 0) + ' 个窗口)';
    setTimeout(() => { el.style.display = 'none'; }, 3000);
  } catch (e: any) {
    alert('保存失败: ' + e.message);
  }
}

async function resetMouseConfig() {
  if (!confirm('确定重置鼠标配置为默认值？(单击=播放动作tap, 双击=打开聊天, 右键=右键菜单)')) return;
  try {
    await api('POST', '/api/config/runtime/reset', { section: 'mouseInteractions' });
    await loadMouseConfig();
    const el = document.getElementById('mouse-save-status')!;
    el.style.display = 'inline';
    el.textContent = '已重置为默认值';
    setTimeout(() => { el.style.display = 'none'; }, 3000);
  } catch (e: any) {
    alert('重置失败: ' + e.message);
  }
}

// ============================================================
// Settings — Motion Descriptions Editor
// ============================================================

async function loadMotionDescriptions() {
  try {
    const data = await api('GET', '/api/config/motion-descriptions');
    if (Array.isArray(data)) {
      motionDescList = data;
      renderMotionDescList();
    }
  } catch (e: any) { /* ignore */ }
}

/** Scan the selected pet's model and auto-add any motions not yet in the list.
 *  Generates motionName values that work with stateToMotionGroup (e.g. "tap", "flick"). */
async function autoLoadMotions() {
  const sel = document.getElementById('motion-desc-pet-select') as HTMLSelectElement;
  if (!sel.value && pets.length > 0) sel.value = pets[0].petId;
  const petId = sel.value;
  if (!petId) { alert('请先选择宠物'); return; }

  try {
    const data = await api('GET', '/api/pets/' + encodeURIComponent(petId) + '/motions');
    if (data.error) { alert('扫描失败: ' + data.error); return; }

    const groups: Record<string, string[]> = data.groups || {};
    const groupNames = Object.keys(groups);

    const info = document.getElementById('motion-desc-model-info')!;
    info.textContent = '模型: ' + (data.modelName || '未知') +
      ' | 动作组: ' + (groupNames.length > 0 ? groupNames.map(g => g || '(default)').join(', ') : '无');

    // Map group name → canonical motion name that stateToMotionGroup understands
    const canonicalName = (group: string): string => {
      const g = group.toLowerCase();
      if (g === 'tap' || g === 'tap@body') return g;
      if (g.startsWith('flick')) return g;
      if (g === 'idle') return 'idle';
      if (g === '') return 'special';
      // For unknown groups, use the group name directly (findBestMotion will try it)
      return group;
    };

    const existingNames = new Set(motionDescList.map(e => e.motionName));
    let addedCount = 0;

    for (const group of groupNames) {
      const name = canonicalName(group);
      if (!existingNames.has(name)) {
        const files = groups[group];
        const fileList = files.map(f => f.replace(/^.*[\\/]/, '').replace('.motion3.json', '')).join(', ');
        motionDescList.push({
          motionName: name,
          description: '',
          usageHint: '模型组: ' + (group || '(default)') + ' [' + files.length + '个动作] ' + fileList,
        });
        existingNames.add(name);
        addedCount++;
      }
    }

    renderMotionDescList();
    info.textContent += ' | 新增 ' + addedCount + ' 个动作';
  } catch (e: any) {
    alert('扫描失败: ' + e.message);
  }
}

function renderMotionDescList() {
  const container = document.getElementById('motion-desc-list')!;
  if (motionDescList.length === 0) {
    container.innerHTML = '<div style="font-size:11px;color:var(--text2);">暂无动作描述，选择宠物后点击"从模型加载动作"自动导入</div>';
    return;
  }
  container.innerHTML = motionDescList.map((entry, i) =>
    '<div class="motion-desc-row">' +
      '<input value="' + escAttr(entry.motionName || '') + '" ' +
        'onchange="motionDescList[' + i + '].motionName=this.value" ' +
        'placeholder="动作名" style="font-size:11px;">' +
      '<input value="' + escAttr(entry.description || '') + '" ' +
        'onchange="motionDescList[' + i + '].description=this.value" ' +
        'placeholder="动作描述（外观）" style="font-size:11px;">' +
      '<input value="' + escAttr(entry.usageHint || '') + '" ' +
        'onchange="motionDescList[' + i + '].usageHint=this.value" ' +
        'placeholder="使用场景（何时触发）" style="font-size:11px;">' +
      '<button class="btn-danger btn-xs" onclick="motionDescList.splice(' + i + ',1);renderMotionDescList();">✕</button>' +
    '</div>'
  ).join('');
}

function addMotionDescRow() {
  motionDescList.push({ motionName: '', description: '', usageHint: '' });
  renderMotionDescList();
}

async function saveMotionDescriptions() {
  try {
    await api('POST', '/api/config/motion-descriptions', motionDescList);
    const el = document.getElementById('motion-desc-save-status')!;
    el.style.display = 'inline';
    setTimeout(() => { el.style.display = 'none'; }, 2000);
  } catch (e: any) {
    alert('保存失败: ' + e.message);
  }
}

// ============================================================
// Helpers
// ============================================================
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ============================================================
// Init
// ============================================================
loadPets();
loadModels();
loadLLMConfig();

// Refresh pet list periodically
setInterval(loadPets, 5000);
