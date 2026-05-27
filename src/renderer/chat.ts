// Chat window logic
export {}; // Make this a module to avoid global scope conflicts

const { ipcRenderer } = require('electron');

// ---- State ----
let petId: string = '';
let petName: string = 'Pet';
let petColor: string = '#ff9966';
let isThinking: boolean = false;

// ---- DOM ----
const messagesEl = document.getElementById('messages')!;
const inputEl = document.getElementById('msg-input') as HTMLInputElement;
const sendBtn = document.getElementById('send-btn') as HTMLButtonElement;
const statusEl = document.getElementById('pet-status')!;

// ---- Init ----
ipcRenderer.on('chat:init', (_event: any, data: { petId: string; petName: string; petColor: string }) => {
  petId = data.petId;
  petName = data.petName;
  petColor = data.petColor;

  document.title = `${petName} - Chat`;
  document.getElementById('pet-name')!.textContent = petName;
  (document.getElementById('pet-avatar') as HTMLElement).style.background = petColor;
  (document.getElementById('pet-avatar') as HTMLElement).textContent = petName[0] || '宠';

  // Update existing pet avatar elements
  document.querySelectorAll('.pet-avatar-bg').forEach(el => {
    (el as HTMLElement).style.background = petColor;
  });
  document.documentElement.style.setProperty('--pet-color', petColor);
  sendBtn.style.background = petColor;

  inputEl.focus();
});

// Receive messages from the pet
ipcRenderer.on('chat:response', (_event: any, data: { text: string }) => {
  removeTypingIndicator();
  isThinking = false;
  updateSendButton();
  statusEl.textContent = '在线';
  addMessage('pet', data.text);
});

ipcRenderer.on('chat:error', (_event: any, data: { text: string }) => {
  removeTypingIndicator();
  isThinking = false;
  updateSendButton();
  statusEl.textContent = '在线';
  addMessage('pet', '抱歉，出错了：' + data.text);
});

// ---- Send ----
function sendMessage(): void {
  const text = inputEl.value.trim();
  if (!text || isThinking || !petId) return;

  inputEl.value = '';
  addMessage('user', text);
  setThinking(true);
  statusEl.textContent = '思考中...';

  ipcRenderer.invoke('chat:send', petId, text).catch((err: Error) => {
    removeTypingIndicator();
    isThinking = false;
    updateSendButton();
    statusEl.textContent = '在线';
    addMessage('pet', '发送失败：' + err.message);
  });
}

// ---- Messages ----
function addMessage(role: 'user' | 'pet', text: string): void {
  const row = document.createElement('div');
  row.className = `msg-row ${role}`;

  const avatar = document.createElement('div');
  avatar.className = `msg-avatar ${role}-avatar`;
  avatar.style.background = role === 'user' ? '#42a5f5' : petColor;
  avatar.textContent = role === 'user' ? '我' : (petName[0] || '宠');
  row.appendChild(avatar);

  const wrapper = document.createElement('div');
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  bubble.textContent = text;
  wrapper.appendChild(bubble);

  const time = document.createElement('div');
  time.className = 'msg-time';
  time.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  wrapper.appendChild(time);

  row.appendChild(wrapper);
  messagesEl.appendChild(row);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function setThinking(active: boolean): void {
  isThinking = active;
  if (active) {
    const row = document.createElement('div');
    row.className = 'msg-row pet typing-row';
    row.id = 'typing-row';

    const avatar = document.createElement('div');
    avatar.className = 'msg-avatar pet-avatar';
    avatar.style.background = petColor;
    avatar.textContent = petName[0] || '宠';
    row.appendChild(avatar);

    const indicator = document.createElement('div');
    indicator.className = 'msg-bubble typing-indicator';
    for (let i = 0; i < 3; i++) {
      const dot = document.createElement('div');
      dot.className = 'typing-dot';
      indicator.appendChild(dot);
    }
    row.appendChild(indicator);
    messagesEl.appendChild(row);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }
  updateSendButton();
}

function removeTypingIndicator(): void {
  const row = document.getElementById('typing-row');
  if (row) row.remove();
}

function updateSendButton(): void {
  sendBtn.disabled = isThinking;
}

function clearChat(): void {
  messagesEl.innerHTML = '';
  addMessage('pet', '对话已清空，有什么可以帮你的吗？');
}

// ---- Keyboard ----
inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

// ---- Button events ----
sendBtn.addEventListener('click', sendMessage);

const clearBtn = document.getElementById('clear-btn');
if (clearBtn) clearBtn.addEventListener('click', clearChat);
