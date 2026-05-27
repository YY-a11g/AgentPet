// Chat window logic — uses preload API (contextIsolation safe)
(function () {
  'use strict';

  var api = window.chatAPI;
  if (!api) {
    console.error('[Chat] preload API not available — chat disabled');
    return;
  }

  // ---- State ----
  var petId = '';
  var petName = 'Pet';
  var petColor = '#ff9966';
  var isThinking = false;

  // ---- DOM ----
  var messagesEl = document.getElementById('messages');
  var inputEl = document.getElementById('msg-input');
  var sendBtn = document.getElementById('send-btn');
  var statusEl = document.getElementById('pet-status');

  // ---- Init ----
  api.onInit(function (data) {
    petId = data.petId;
    petName = data.petName;
    petColor = data.petColor;

    document.title = petName + ' - Chat';
    document.getElementById('pet-name').textContent = petName;
    var avatar = document.getElementById('pet-avatar');
    avatar.style.background = petColor;
    avatar.textContent = petName[0] || '宠';

    document.querySelectorAll('.pet-avatar-bg').forEach(function (el) {
      el.style.background = petColor;
    });
    document.documentElement.style.setProperty('--pet-color', petColor);
    sendBtn.style.background = petColor;

    // Load existing conversation history
    api.getHistory(petId).then(function (msgs) {
      if (msgs && msgs.length > 0) {
        messagesEl.innerHTML = '';
        msgs.forEach(function (m) {
          if (m.role === 'user' || m.role === 'assistant') {
            addMessage(m.role, m.content);
          }
        });
      }
    });

    inputEl.focus();
  });

  api.onResponse(function (data) {
    removeTypingIndicator();
    isThinking = false;
    updateSendButton();
    statusEl.textContent = '在线';
    addMessage('pet', data.text);
  });

  api.onError(function (data) {
    removeTypingIndicator();
    isThinking = false;
    updateSendButton();
    statusEl.textContent = '在线';
    addMessage('pet', '抱歉，出错了：' + data.text);
  });

  // ---- Send ----
  function sendMessage() {
    var text = inputEl.value.trim();
    if (!text || isThinking || !petId) return;

    inputEl.value = '';
    addMessage('user', text);
    setThinking(true);
    statusEl.textContent = '思考中...';

    api.send(petId, text).catch(function (err) {
      removeTypingIndicator();
      isThinking = false;
      updateSendButton();
      statusEl.textContent = '在线';
      addMessage('pet', '发送失败：' + err.message);
    });
  }

  // ---- Messages ----
  function addMessage(role, text) {
    var row = document.createElement('div');
    row.className = 'msg-row ' + role;

    var avatar = document.createElement('div');
    avatar.className = 'msg-avatar ' + role + '-avatar';
    avatar.style.background = role === 'user' ? '#42a5f5' : petColor;
    avatar.textContent = role === 'user' ? '我' : (petName[0] || '宠');
    row.appendChild(avatar);

    var wrapper = document.createElement('div');
    var bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.textContent = text;
    wrapper.appendChild(bubble);

    var time = document.createElement('div');
    time.className = 'msg-time';
    time.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    wrapper.appendChild(time);

    row.appendChild(wrapper);
    messagesEl.appendChild(row);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function setThinking(active) {
    isThinking = active;
    if (active) {
      var row = document.createElement('div');
      row.className = 'msg-row pet typing-row';
      row.id = 'typing-row';

      var avatar = document.createElement('div');
      avatar.className = 'msg-avatar pet-avatar';
      avatar.style.background = petColor;
      avatar.textContent = petName[0] || '宠';
      row.appendChild(avatar);

      var indicator = document.createElement('div');
      indicator.className = 'msg-bubble typing-indicator';
      for (var i = 0; i < 3; i++) {
        var dot = document.createElement('div');
        dot.className = 'typing-dot';
        indicator.appendChild(dot);
      }
      row.appendChild(indicator);
      messagesEl.appendChild(row);
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
    updateSendButton();
  }

  function removeTypingIndicator() {
    var row = document.getElementById('typing-row');
    if (row) row.remove();
  }

  function updateSendButton() {
    sendBtn.disabled = isThinking;
  }

  function clearChat() {
    messagesEl.innerHTML = '';
    addMessage('pet', '对话已清空，有什么可以帮你的吗？');
  }

  // ---- Keyboard ----
  inputEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });

  sendBtn.addEventListener('click', sendMessage);

  var clearBtn = document.getElementById('clear-btn');
  if (clearBtn) clearBtn.addEventListener('click', clearChat);
})();
