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
  var petAvatar = '';
  var isThinking = false;

  // ---- DOM ----
  var messagesEl = document.getElementById('messages');
  var inputEl = document.getElementById('msg-input');
  var sendBtn = document.getElementById('send-btn');
  var statusEl = document.getElementById('pet-status');
  var statusDot = document.getElementById('pet-status-dot');

  // ---- Init ----
  api.onInit(function (data) {
    petId = data.petId;
    petName = data.petName;
    petColor = data.petColor;
    petAvatar = data.petAvatar || '';

    document.title = petName + ' - Chat';
    document.getElementById('pet-name').textContent = petName;

    var avatar = document.getElementById('pet-avatar');
    if (petAvatar) {
      avatar.innerHTML = '';
      var img = document.createElement('img');
      img.src = petAvatar;
      img.style.cssText = 'width:100%;height:100%;border-radius:50%;object-fit:cover;';
      avatar.appendChild(img);
      avatar.style.background = 'none';
    } else {
      avatar.style.background = petColor;
      avatar.textContent = petName[0] || '宠';
    }

    document.documentElement.style.setProperty('--pet-color', petColor);
    sendBtn.style.background = petColor;

    // Update all pet-avatar colored elements
    var petAvatars = document.querySelectorAll('.pet-avatar-bg, .msg-avatar.pet-avatar');
    petAvatars.forEach(function (el) {
      el.style.background = petColor;
    });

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
    updateStatus('online');
    updateSendButton();
    addMessage('pet', data.text);
  });

  api.onError(function (data) {
    removeTypingIndicator();
    isThinking = false;
    updateStatus('online');
    updateSendButton();
    addMessage('pet', '抱歉，出错了：' + data.text);
  });

  // ---- Status ----
  function updateStatus(state) {
    if (state === 'thinking') {
      statusEl.textContent = '思考中...';
      statusDot.className = 'pet-status-dot thinking';
    } else {
      statusEl.textContent = '在线';
      statusDot.className = 'pet-status-dot';
    }
  }

  // ---- Send ----
  function sendMessage() {
    var text = inputEl.value.trim();
    if (!text || isThinking || !petId) return;

    inputEl.value = '';
    addMessage('user', text);
    setThinking(true);
    updateStatus('thinking');

    api.send(petId, text).catch(function (err) {
      removeTypingIndicator();
      isThinking = false;
      updateStatus('online');
      updateSendButton();
      addMessage('pet', '发送失败：' + err.message);
    });
  }

  // ---- Messages ----
  function addMessage(role, text) {
    var row = document.createElement('div');
    row.className = 'msg-row ' + role;

    // Avatar
    var avatar = document.createElement('div');
    avatar.className = 'msg-avatar ' + role + '-avatar';
    if (role !== 'user' && petAvatar) {
      avatar.style.background = 'none';
      var img = document.createElement('img');
      img.src = petAvatar;
      img.style.cssText = 'width:100%;height:100%;border-radius:50%;object-fit:cover;';
      avatar.appendChild(img);
    } else {
      avatar.style.background = role === 'user' ? '#5b9bd5' : petColor;
      avatar.textContent = role === 'user' ? '我' : (petName[0] || '宠');
    }
    row.appendChild(avatar);

    // Body
    var body = document.createElement('div');
    body.className = 'msg-body';

    var bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.textContent = text;
    body.appendChild(bubble);

    var time = document.createElement('div');
    time.className = 'msg-time';
    time.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    body.appendChild(time);

    row.appendChild(body);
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
      if (petAvatar) {
        avatar.style.background = 'none';
        var img = document.createElement('img');
        img.src = petAvatar;
        img.style.cssText = 'width:100%;height:100%;border-radius:50%;object-fit:cover;';
        avatar.appendChild(img);
      } else {
        avatar.style.background = petColor;
        avatar.textContent = petName[0] || '宠';
      }
      row.appendChild(avatar);

      var body = document.createElement('div');
      body.className = 'msg-body';

      var indicator = document.createElement('div');
      indicator.className = 'msg-bubble typing-indicator';
      for (var i = 0; i < 3; i++) {
        var dot = document.createElement('div');
        dot.className = 'typing-dot';
        indicator.appendChild(dot);
      }
      body.appendChild(indicator);
      row.appendChild(body);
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
