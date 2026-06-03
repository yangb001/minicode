const messagesEl = document.getElementById("messages");
const chatForm = document.getElementById("chat-form");
const inputEl = document.getElementById("input");
const clearBtn = document.getElementById("clear-btn");
const turnsEl = document.getElementById("turns");
const tokensEl = document.getElementById("tokens");
const submitBtn = chatForm.querySelector('button[type="submit"]');

// Auto-resize textarea
inputEl.addEventListener("input", () => {
  inputEl.style.height = "auto";
  inputEl.style.height = Math.min(inputEl.scrollHeight, 200) + "px";
});

// Submit on Enter (Shift+Enter for newline)
inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    chatForm.requestSubmit();
  }
});

// Add a message bubble to the UI
function addMessage(role, content) {
  const div = document.createElement("div");
  div.className = `message ${role}`;
  div.innerHTML =
    '<div class="role">' + role + '</div>' +
    '<div class="content">' + escapeHtml(content) + '</div>';
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

// Add a tool-call block
function addToolCall(toolCall) {
  const div = document.createElement("div");
  div.className = "tool-call";
  div.innerHTML =
    '<div class="name">' + escapeHtml(toolCall.name) + '</div>' +
    '<div class="args">' + escapeHtml(toolCall.arguments) + '</div>';
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// Add a tool-result block
function addToolResult(name, result, isError) {
  var div = document.createElement("div");
  div.className = "tool-result";
  var label = escapeHtml(name);
  if (isError) label += " (error)";
  // Truncate very long results for display
  var displayResult = result.length > 2000 ? result.slice(0, 2000) + "\n... (truncated)" : result;
  div.innerHTML =
    '<div class="name">' + label + '</div>' +
    '<div class="content">' + escapeHtml(displayResult) + '</div>';
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// HTML-escape helper
function escapeHtml(text) {
  var div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

// Update stats display
function updateStats(stats) {
  turnsEl.textContent = "Turns: " + stats.turnCount;
  tokensEl.textContent = "Tokens: " + stats.totalTokens;
}

// Set busy state (disable input while agent is working)
function setBusy(busy) {
  submitBtn.disabled = busy;
  inputEl.disabled = busy;
  if (!busy) {
    inputEl.focus();
  }
}

// Send a message via SSE streaming
async function sendMessage(message) {
  setBusy(true);
  addMessage("user", message);

  var currentAssistant = null;

  try {
    var response = await fetch("/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: message }),
    });

    if (!response.ok) {
      addMessage("error", "HTTP error: " + response.status);
      return;
    }

    var reader = response.body.getReader();
    var decoder = new TextDecoder();
    var buffer = "";

    while (true) {
      var result = await reader.read();
      if (result.done) break;

      buffer += decoder.decode(result.value, { stream: true });
      var lines = buffer.split("\n");
      buffer = lines.pop(); // keep incomplete line in buffer

      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (!line.startsWith("data: ")) continue;

        try {
          var event = JSON.parse(line.slice(6));

          switch (event.type) {
            case "text_delta":
              if (!currentAssistant) {
                currentAssistant = document.createElement("div");
                currentAssistant.className = "message assistant";
                currentAssistant.innerHTML =
                  '<div class="role">assistant</div>' +
                  '<div class="content"></div>';
                messagesEl.appendChild(currentAssistant);
              }
              currentAssistant.querySelector(".content").textContent += event.text;
              messagesEl.scrollTop = messagesEl.scrollHeight;
              break;

            case "tool_call_start":
              addToolCall(event.toolCall);
              break;

            case "tool_result":
              addToolResult(event.name, event.result, event.isError);
              break;

            case "turn_end":
              updateStats(event.stats);
              break;

            case "error":
              addMessage("error", event.message);
              break;

            case "done":
              currentAssistant = null;
              break;
          }
        } catch (_e) {
          // Ignore parse errors for partial SSE data
        }
      }
    }
  } catch (err) {
    addMessage("error", "Request failed: " + err.message);
  } finally {
    setBusy(false);
  }
}

// Form submit handler
chatForm.addEventListener("submit", function (e) {
  e.preventDefault();
  var message = inputEl.value.trim();
  if (!message) return;

  inputEl.value = "";
  inputEl.style.height = "auto";
  sendMessage(message);
});

// Clear history
clearBtn.addEventListener("click", function () {
  fetch("/api/history", { method: "DELETE" }).then(function () {
    messagesEl.innerHTML = "";
    turnsEl.textContent = "Turns: 0";
    tokensEl.textContent = "Tokens: 0";
  });
});

// Load history and stats on page load
async function loadHistory() {
  try {
    var response = await fetch("/api/history");
    var history = await response.json();

    for (var i = 0; i < history.length; i++) {
      var msg = history[i];
      var text = "";
      if (typeof msg.content === "string") {
        text = msg.content;
      } else if (Array.isArray(msg.content)) {
        text = msg.content
          .filter(function (p) { return p.type === "text"; })
          .map(function (p) { return p.text || ""; })
          .join("");
      }
      if (text) {
        addMessage(msg.role, text);
      }
    }

    var statsResponse = await fetch("/api/stats");
    var stats = await statsResponse.json();
    updateStats(stats);
  } catch (_e) {
    // Silently fail on initial load
  }
}

loadHistory();
