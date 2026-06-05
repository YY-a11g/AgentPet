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
// Toast system
// ============================================================
function showToast(message: string, type: 'success' | 'error' | 'info' = 'success'): void {
  const container = document.getElementById('toast-container')!;
  const toast = document.createElement('div');
  toast.className = 'toast ' + type;
  const icons: Record<string, string> = { success: '✓', error: '✗', info: 'ℹ' };
  toast.innerHTML = '<span>' + icons[type] + '</span><span>' + message + '</span>';
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('removing');
    setTimeout(() => toast.remove(), 250);
  }, 2800);
}

// ============================================================
// State
// ============================================================
let pets: any[] = [];
let models: { name: string; path: string; modelType: string }[] = [];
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
      (p as HTMLElement).style.display = '';
    });
    tab.classList.add('active');
    const panelName = (tab as HTMLElement).dataset.panel;
    const panel = document.getElementById('panel-' + panelName);
    if (panel) {
      panel.classList.add('active');
      // Chat panel uses flex layout
      if (panel.classList.contains('flex-row')) {
        panel.style.display = 'flex';
      }
    }
    if (panelName === 'appearance') refreshModels();
    if (panelName === 'chat') renderContactList();
    if (panelName === 'settings') { loadMouseConfig(); loadMotionDescriptions(); }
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
  updateHeaderCount();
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

function updateHeaderCount() {
  const el = document.getElementById('header-pet-count');
  if (el) el.textContent = pets.length + ' 只宠物';
  const subtitle = document.getElementById('pet-count-subtitle');
  if (subtitle) {
    subtitle.textContent = pets.length > 0
      ? '已启动 ' + pets.length + ' 个宠物实例'
      : '管理所有桌面宠物实例';
  }
}

// ============================================================
// Pet list rendering (card-based)
// ============================================================
function renderPetList() {
  const el = document.getElementById('pet-list')!;
  if (pets.length === 0) {
    el.innerHTML = '<div class="empty-state">' +
      '<div class="empty-state-icon">\u{1f43e}</div>' +
      '<div class="empty-state-title">还没有宠物</div>' +
      '<div class="empty-state-desc">点击下方按钮创建你的第一只桌面宠物</div>' +
      '</div>';
    return;
  }
  el.innerHTML = '<div class="pet-grid">' + pets.map(p => {
    const stateClass = p.state === 'executing' ? 'busy' : 'idle';
    const stateLabel = p.state === 'executing' ? '工作中' : '空闲';
    const initials = esc(p.name.slice(0, 2));
    const roleClass = escAttr(p.role);
    return '<div class="pet-card">' +
      '<div class="pet-card-top">' +
        '<div class="pet-avatar ' + roleClass + '">' + initials + '</div>' +
        '<div class="pet-info">' +
          '<div class="pet-name">' + esc(p.name) + '</div>' +
          '<div class="pet-role">' + esc(p.role) + '</div>' +
        '</div>' +
        '<span class="pet-state ' + stateClass + '">' +
          '<span class="pet-state-dot"></span>' + stateLabel +
        '</span>' +
      '</div>' +
      '<div class="pet-card-actions">' +
        '<button class="btn-ghost btn-xs" onclick="openEditPet(\'' + escAttr(p.petId) + '\')">✎ 编辑</button>' +
        '<button class="btn-danger btn-xs" onclick="destroyPet(\'' + escAttr(p.petId) + '\')">✕ 删除</button>' +
      '</div>' +
    '</div>';
  }).join('') + '</div>';
}

function updatePetSelects() {
  const selects = ['appearance-pet-select', 'mouse-pet-select', 'motion-desc-pet-select'];
  for (const id of selects) {
    const sel = document.getElementById(id) as HTMLSelectElement;
    if (!sel) continue;
    const current = sel.value;
    sel.innerHTML = '<option value="">-- 选择宠物 --</option>' +
      pets.map(p => '<option value="' + escAttr(p.petId) + '">' + esc(p.name) + ' (' + esc(p.role) + ')</option>').join('');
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
    models.map(m => {
      const typeLabel = m.modelType === '3d-vrm' ? '[3D VRM]' : m.modelType === '3d-glb' ? '[3D GLB]' : '[Live2D]';
      return '<option value="' + esc(m.path) + '">' + typeLabel + ' ' + esc(m.name) + '</option>';
    }).join('');
}

// ============================================================
// Pet actions
// ============================================================
async function createPet(role: string) {
  const name = (document.getElementById('new-pet-name') as HTMLInputElement)?.value?.trim();
  try {
    const body: any = { role };
    if (name) body.name = name;
    await api('POST', '/api/pets', body);
    // Clear input
    const inp = document.getElementById('new-pet-name') as HTMLInputElement;
    if (inp) inp.value = '';
    await loadPets();
    showToast('宠物创建成功', 'success');
  } catch (e: any) {
    showToast('创建失败: ' + e.message, 'error');
  }
}

async function destroyPet(petId: string) {
  if (!confirm('确定删除这只宠物？')) return;
  await api('DELETE', '/api/pets/' + encodeURIComponent(petId));
  if (activePetId === petId) activePetId = '';
  await loadPets();
  showToast('宠物已删除', 'info');
}

// ============================================================
// Pet Edit dialog
// ============================================================
function openEditPet(petId: string) {
  const pet = pets.find(p => p.petId === petId);
  if (!pet) return;
  (document.getElementById('edit-pet-id') as HTMLInputElement).value = petId;
  (document.getElementById('edit-pet-name') as HTMLInputElement).value = pet.name || '';
  (document.getElementById('edit-pet-role') as HTMLSelectElement).value = pet.role || 'companion';
  (document.getElementById('edit-pet-openness') as HTMLInputElement).value = String((pet.personality?.traits?.openness ?? 0.6) * 100);
  (document.getElementById('edit-pet-extraversion') as HTMLInputElement).value = String((pet.personality?.traits?.extraversion ?? 0.7) * 100);
  (document.getElementById('edit-pet-playfulness') as HTMLInputElement).value = String((pet.personality?.speechStyle?.playfulness ?? 0.7) * 100);
  (document.getElementById('edit-pet-formality') as HTMLInputElement).value = String((pet.personality?.speechStyle?.formality ?? 0.3) * 100);
  (document.getElementById('edit-pet-empathy') as HTMLInputElement).value = String((pet.personality?.speechStyle?.empathy ?? 0.8) * 100);
  document.getElementById('edit-dialog')!.style.display = 'flex';

  // Load soul
  api('GET', '/api/pets/' + encodeURIComponent(petId) + '/soul').then(r => {
    (document.getElementById('edit-pet-soul') as HTMLTextAreaElement).value = r.content || '';
  }).catch(() => {});
}

function closeEditPet() {
  document.getElementById('edit-dialog')!.style.display = 'none';
}

async function saveEditPet() {
  const petId = (document.getElementById('edit-pet-id') as HTMLInputElement).value;
  const name = (document.getElementById('edit-pet-name') as HTMLInputElement).value.trim();
  const role = (document.getElementById('edit-pet-role') as HTMLSelectElement).value;
  const openness = parseInt((document.getElementById('edit-pet-openness') as HTMLInputElement).value) / 100;
  const extraversion = parseInt((document.getElementById('edit-pet-extraversion') as HTMLInputElement).value) / 100;
  const playfulness = parseInt((document.getElementById('edit-pet-playfulness') as HTMLInputElement).value) / 100;
  const formality = parseInt((document.getElementById('edit-pet-formality') as HTMLInputElement).value) / 100;
  const empathy = parseInt((document.getElementById('edit-pet-empathy') as HTMLInputElement).value) / 100;

  try {
    await api('POST', '/api/pets/' + encodeURIComponent(petId) + '/edit', {
      name,
      role,
      personality: {
        traits: { openness, extraversion, conscientiousness: 0.5, agreeableness: 0.8, neuroticism: 0.3 },
        speechStyle: { formality, playfulness, empathy, verbosity: 0.5 },
        interests: [],
        boundaries: [],
      },
    });
    showToast('修改已保存', 'success');
    closeEditPet();
    await loadPets();
  } catch (e: any) { showToast('保存失败: ' + e.message, 'error'); }
}

async function saveSoul() {
  const petId = (document.getElementById('edit-pet-id') as HTMLInputElement).value;
  const content = (document.getElementById('edit-pet-soul') as HTMLTextAreaElement).value;
  try {
    await api('POST', '/api/pets/' + encodeURIComponent(petId) + '/soul', { content });
    showToast('角色设定已保存', 'success');
  } catch (e: any) { showToast('保存失败: ' + e.message, 'error'); }
}

async function uploadAvatar() {
  const petId = (document.getElementById('edit-pet-id') as HTMLInputElement).value;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result as string;
      await api('POST', '/api/pets/' + encodeURIComponent(petId) + '/avatar', { dataUrl });
      showToast('头像已更新', 'success');
    };
    reader.readAsDataURL(file);
  };
  input.click();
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
  if (!activePetId) { showToast('请先选择宠物', 'error'); return; }
  const w = parseInt((document.getElementById('size-w') as HTMLInputElement).value);
  const h = parseInt((document.getElementById('size-h') as HTMLInputElement).value);
  await api('POST', '/api/pets/' + encodeURIComponent(activePetId) + '/resize', { width: w, height: h });
  showToast('尺寸已应用', 'success');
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
  const typeLabel = model?.modelType === '3d-vrm' ? '3D VRM' : model?.modelType === '3d-glb' ? '3D GLB' : model?.modelType === 'live2d-cubism' ? 'Live2D' : '';
  (document.getElementById('model-info')!).textContent = model
    ? (typeLabel ? '[' + typeLabel + '] ' : '') + '路径: ' + model.path
    : '';
  loadActionList();
}

// ============================================================
// Unified action list (Live2D + VRM + GLB)
// ============================================================
let unifiedActions: any[] = [];

async function loadActionList() {
  const modelPath = (document.getElementById('model-select') as HTMLSelectElement).value;
  const model = models.find(m => m.path === modelPath);
  if (!model) {
    document.getElementById('action-list')!.innerHTML = '<span class="text-muted">请先选择模型</span>';
    return;
  }
  try {
    unifiedActions = await api('GET',
      '/api/unified-actions?model=' + encodeURIComponent(model.path) +
      '&type=' + encodeURIComponent(model.modelType));
  } catch (_) { unifiedActions = []; }
  renderActionList();
}

function renderActionList() {
  const el = document.getElementById('action-list')!;
  if (unifiedActions.length === 0) {
    el.innerHTML = '<span class="text-muted">此模型无可用的动作文件</span>';
    return;
  }
  el.innerHTML = unifiedActions.map((a, i) => {
    const srcBadge = a.source === 'shared'
      ? '<span style="background:var(--accent);color:#fff;font-size:9px;padding:1px 4px;border-radius:2px;">共享</span>'
      : '';
    const loopBadge = a.isLoop
      ? '<span style="background:var(--green-soft);color:var(--green);font-size:9px;padding:1px 4px;border-radius:2px;">循环</span>'
      : '';
    const autoBadge = a.autoTrigger
      ? '<span style="background:#e8e0f0;color:#7c3aed;font-size:9px;padding:1px 4px;border-radius:2px;">自动</span>'
      : '';
    return '<div style="display:flex;align-items:flex-start;gap:8px;padding:6px 0;border-bottom:1px solid var(--border);">' +
      '<div style="flex:1;">' +
        '<div style="display:flex;align-items:center;gap:4px;margin-bottom:2px;">' +
          '<strong>' + esc(a.name) + '</strong>' + srcBadge + loopBadge + autoBadge +
        '</div>' +
        '<div style="color:var(--text-muted);font-size:11px;">' + esc(a.description || '无描述') + '</div>' +
        '<div style="margin-top:2px;">' +
          '<span style="font-size:9px;color:var(--text-muted);">状态: ' + esc(a.triggerState) + '</span>' +
          (a.duration ? '<span style="font-size:9px;color:var(--text-muted);margin-left:6px;">时长: ' + esc(a.duration) + '</span>' : '') +
        '</div>' +
      '</div>' +
      '<button class="btn-sm" style="font-size:10px;flex-shrink:0;" onclick="triggerAction(' + i + ')">触发</button>' +
      '</div>';
  }).join('');
}

async function triggerAction(index: number) {
  const a = unifiedActions[index];
  if (!a || !activePetId) return;
  try {
    // Send the action file + path so the renderer can load and play it
    await api('POST', '/api/pets/' + encodeURIComponent(activePetId) + '/motion', {
      motion: a.triggerState || a.name,
      file: a.file,
      path: a.path,
      modelType: a.modelType,
    });
    showToast('已触发: ' + a.name, 'info');
  } catch (e: any) { showToast('触发失败: ' + e.message, 'error'); }
}

async function applyModel() {
  if (!activePetId) { showToast('请先选择宠物', 'error'); return; }
  const modelPath = (document.getElementById('model-select') as HTMLSelectElement).value;
  if (!modelPath) { showToast('请选择模型', 'error'); return; }
  const model = models.find(m => m.path === modelPath);
  try {
    await api('POST', '/api/pets/' + encodeURIComponent(activePetId) + '/model', {
      path: modelPath,
      modelType: model?.modelType || 'live2d-cubism',
    });
    showToast('模型切换成功', 'success');
  } catch (e: any) {
    showToast('切换失败: ' + e.message, 'error');
  }
}

// ============================================================
// Chat — QQ/WeChat style: contact list left, dialog right
// ============================================================

const chatHistory: Map<string, { role: string; text: string; time: number }[]> = new Map();
let activeChatPetId: string = '';

function getRoleColor(role: string): string {
  switch (role) {
    case 'companion': return 'linear-gradient(135deg, #ff9966, #f97316)';
    case 'assistant': return 'linear-gradient(135deg, #60a5fa, #3b82f6)';
    case 'butler': return 'linear-gradient(135deg, #78909c, #546e7a)';
    case 'researcher': return 'linear-gradient(135deg, #c084fc, #a855f7)';
    case 'cheerleader': return 'linear-gradient(135deg, #f472b6, #ec4899)';
    default: return 'linear-gradient(135deg, #ff9966, #f97316)';
  }
}

function getInitials(name: string): string {
  return name.slice(0, 2);
}

function renderContactList() {
  const el = document.getElementById('chat-contact-list')!;
  const countEl = document.getElementById('chat-contact-count');
  if (countEl) countEl.textContent = String(pets.length);

  if (pets.length === 0) {
    el.innerHTML = '<div class="empty-state">' +
      '<div class="empty-state-icon">\u{1f4ad}</div>' +
      '<div class="empty-state-title">暂无宠物</div>' +
      '<div class="empty-state-desc">先在宠物面板创建一只宠物</div>' +
      '</div>';
    return;
  }
  el.innerHTML = pets.map(p => {
    const lastMsg = chatHistory.get(p.petId)?.slice(-1)[0];
    const preview = lastMsg ? lastMsg.text.slice(0, 30) + (lastMsg.text.length > 30 ? '...' : '') : '点击开始聊天';
    const timeStr = lastMsg ? formatChatTime(lastMsg.time) : '';
    const activeClass = p.petId === activeChatPetId ? ' active' : '';
    const hasUnread = lastMsg && lastMsg.role === 'pet' && p.petId !== activeChatPetId;
    return '<div class="contact-item' + activeClass + '" onclick="selectChatContact(\'' + escAttr(p.petId) + '\')">' +
      '<div class="contact-avatar ' + escAttr(p.role) + '">' + esc(getInitials(p.name)) + '</div>' +
      '<div class="contact-info">' +
        '<div class="contact-name">' + esc(p.name) + '</div>' +
        '<div class="contact-preview">' + esc(preview) + '</div>' +
      '</div>' +
      '<div class="contact-meta">' +
        (timeStr ? '<div class="contact-time">' + esc(timeStr) + '</div>' : '') +
        (hasUnread ? '<div class="contact-badge"></div>' : '') +
      '</div>' +
    '</div>';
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

  renderContactList();

  const placeholder = document.getElementById('chat-dialog-placeholder')!;
  const content = document.getElementById('chat-dialog-content')!;
  placeholder.style.display = 'none';
  content.style.display = 'flex';

  const header = document.getElementById('chat-dialog-header')!;
  header.innerHTML = '<div class="chat-dialog-header-avatar ' + escAttr(pet.role) + '" style="background:' + getRoleColor(pet.role) + ';">' +
    esc(getInitials(pet.name)) + '</div>' +
    '<div><div style="font-size:13px;font-weight:600;">' + esc(pet.name) + '</div>' +
    '<div style="font-size:10px;color:var(--text-muted);">' + esc(pet.role) + '</div></div>';

  // Load shared history from server
  try {
    const serverMsgs = await api('GET', '/api/pets/' + encodeURIComponent(petId) + '/chat/history');
    if (serverMsgs && serverMsgs.length > 0) {
      const entries = serverMsgs.map((m: any) => ({ role: m.role, text: m.content, time: m.timestamp }));
      chatHistory.set(petId, entries);
    }
  } catch (_) { /* ignore */ }

  const msgs = chatHistory.get(petId) || [];
  const msgEl = document.getElementById('chat-dialog-messages')!;
  if (msgs.length === 0) {
    msgEl.innerHTML = '<div style="color:var(--text-muted);font-size:12px;text-align:center;padding:40px 20px;">' +
      '<div style="font-size:32px;margin-bottom:8px;opacity:0.4;">\u{1f4ac}</div>' +
      '开始和 ' + esc(pet.name) + ' 聊天吧' +
      '</div>';
  } else {
    msgEl.innerHTML = msgs.map(m =>
      '<div class="chat-msg ' + m.role + '">' + esc(m.text) + '</div>'
    ).join('');
  }
  msgEl.scrollTop = msgEl.scrollHeight;

  (document.getElementById('chat-dialog-input') as HTMLInputElement).focus();
}

async function sendChatDialog() {
  if (!activeChatPetId) return;
  const input = document.getElementById('chat-dialog-input') as HTMLInputElement;
  const msg = input.value.trim();
  if (!msg) return;

  appendDialogMessage('user', msg);
  input.value = '';

  try {
    const res = await api('POST', '/api/pets/' + encodeURIComponent(activeChatPetId) + '/chat', { message: msg });
    appendDialogMessage('pet', res.text || '(无回复)');
  } catch (e: any) {
    appendDialogMessage('pet', '错误: ' + e.message);
  }
}

function appendDialogMessage(role: string, text: string) {
  if (!chatHistory.has(activeChatPetId)) chatHistory.set(activeChatPetId, []);
  chatHistory.get(activeChatPetId)!.push({ role, text, time: Date.now() });

  const msgEl = document.getElementById('chat-dialog-messages');
  if (msgEl) {
    const ph = msgEl.querySelector('div:first-child');
    if (ph && ph.querySelector('[style]')) ph.remove();

    const div = document.createElement('div');
    div.className = 'chat-msg ' + role;
    div.textContent = text;
    msgEl.appendChild(div);
    msgEl.scrollTop = msgEl.scrollHeight;
  }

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
    status.classList.add('visible');
    setTimeout(() => { status.classList.remove('visible'); }, 2000);
  } catch (e: any) {
    showToast('保存失败: ' + e.message, 'error');
  }
}

async function applyStrategy() {
  const strategy = (document.getElementById('coord-strategy') as HTMLSelectElement).value;
  await api('POST', '/api/coordinator/strategy', { strategy });
  showToast('策略已更新', 'success');
}

// ============================================================
// Settings — Mouse Interaction Config
// ============================================================

function onMousePetChange() {
  const petId = (document.getElementById('mouse-pet-select') as HTMLSelectElement).value;
  if (petId) loadMouseMotions();
}

async function loadMouseConfig() {
  try {
    const cfg = await api('GET', '/api/config/mouse');
    if (cfg) setMouseConfigUI(cfg);
  } catch (e: any) { /* ignore */ }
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
    el.classList.add('visible');
    el.textContent = '✓ 已保存 (已推送到 ' + (res.broadcastTo || 0) + ' 个窗口)';
    setTimeout(() => { el.classList.remove('visible'); }, 3000);
  } catch (e: any) {
    showToast('保存失败: ' + e.message, 'error');
  }
}

async function resetMouseConfig() {
  if (!confirm('确定重置鼠标配置为默认值？(单击=播放动作tap, 双击=打开聊天, 右键=右键菜单)')) return;
  try {
    await api('POST', '/api/config/runtime/reset', { section: 'mouseInteractions' });
    await loadMouseConfig();
    const el = document.getElementById('mouse-save-status')!;
    el.classList.add('visible');
    el.textContent = '✓ 已重置为默认值';
    setTimeout(() => { el.classList.remove('visible'); }, 3000);
  } catch (e: any) {
    showToast('重置失败: ' + e.message, 'error');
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

async function autoLoadMotions() {
  const sel = document.getElementById('motion-desc-pet-select') as HTMLSelectElement;
  if (!sel.value && pets.length > 0) sel.value = pets[0].petId;
  const petId = sel.value;
  if (!petId) { showToast('请先选择宠物', 'error'); return; }

  try {
    const data = await api('GET', '/api/pets/' + encodeURIComponent(petId) + '/motions');
    if (data.error) { showToast('扫描失败: ' + data.error, 'error'); return; }

    const groups: Record<string, string[]> = data.groups || {};
    const groupNames = Object.keys(groups);

    const info = document.getElementById('motion-desc-model-info')!;
    info.textContent = '模型: ' + (data.modelName || '未知') +
      ' | 动作组: ' + (groupNames.length > 0 ? groupNames.map(g => g || '(default)').join(', ') : '无');

    const canonicalName = (group: string): string => {
      const g = group.toLowerCase();
      if (g === 'tap' || g === 'tap@body') return g;
      if (g.startsWith('flick')) return g;
      if (g === 'idle') return 'idle';
      if (g === '') return 'special';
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
    showToast('已加载 ' + addedCount + ' 个新动作', 'success');
  } catch (e: any) {
    showToast('扫描失败: ' + e.message, 'error');
  }
}

function renderMotionDescList() {
  const container = document.getElementById('motion-desc-list')!;
  if (motionDescList.length === 0) {
    container.innerHTML = '<div class="text-muted" style="padding:12px 0;">暂无动作描述，选择宠物后点击“从模型加载动作”自动导入</div>';
    return;
  }
  container.innerHTML = motionDescList.map((entry, i) =>
    '<div class="motion-desc-row">' +
      '<input value="' + escAttr(entry.motionName || '') + '" ' +
        'onchange="motionDescList[' + i + '].motionName=this.value" ' +
        'placeholder="动作名">' +
      '<input value="' + escAttr(entry.description || '') + '" ' +
        'onchange="motionDescList[' + i + '].description=this.value" ' +
        'placeholder="动作描述（外观）">' +
      '<input value="' + escAttr(entry.usageHint || '') + '" ' +
        'onchange="motionDescList[' + i + '].usageHint=this.value" ' +
        'placeholder="使用场景（何时触发）">' +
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
    el.classList.add('visible');
    setTimeout(() => { el.classList.remove('visible'); }, 2000);
  } catch (e: any) {
    showToast('保存失败: ' + e.message, 'error');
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
