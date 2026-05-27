// Chat window logic — uses preload API (contextIsolation safe)
export {};

declare global {
  interface Window {
    chatAPI: {
      onInit: (cb: (data: { petId: string; petName: string; petColor: string }) => void) => void;
      onResponse: (cb: (data: { text: string }) => void) => void;
      onError: (cb: (data: { text: string }) => void) => void;
      send: (petId: string, message: string) => Promise<{ text: string }>;
    };
  }
}

const api = window.chatAPI;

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
api.onInit((data) => {
  petId = data.petId;
  petName = data.petName;
  petColor = data.petColor;

  document.title = `${petName} - Chat`;
  document.getElementById('pet-name')!.textContent = petName;
  (document.getElementById('pet-avatar') as HTMLElement).style.background = petColor;
  (document.getElementById('pet-avatar') as HTMLElement).textContent = petName[0] || '宠';

  document.querySelectorAll('.pet-avatar-bg').forEach((el) => {
    (el as HTMLElement).style.background = petColor;
  });
  document.documentElement.style.setProperty('--pet-color', petColor);
  sendBtn.style.background = petColor;

  inputEl.focus();
});

api.onResponse((data) => {
  removeTypingIndicator();
  isThinking = false;
  updateSendButton();
  statusEl.textContent = '在线';
  addMessage('pet', data.text);
});

api.onError((data) => {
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

  api.send(petId, text).catch((err: Error) => {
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
  avatar.textContent = role === 'user' ? '我' : petName[0] || '宠';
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

sendBtn.addEventListener('click', sendMessage);

const clearBtn = document.getElementById('clear-btn');
if (clearBtn) clearBtn.addEventListener('click', clearChat);
