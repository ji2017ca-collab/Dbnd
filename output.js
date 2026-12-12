/**
 * output.js — Panel de salida, errores y depurador del editor.
 */
export class OutputPanel {
  constructor(editor) {
    this.editor = editor;
    this.lines = [];
    this.errors = [];
    this.warnings = 0;
    this.maxLines = 2000;
    this.filter = '';
    this.autoscroll = true;
    this.el = document.getElementById('output-lines');
    this.badge = document.getElementById('err-badge');
    this.statusErrors = document.getElementById('status-errors');
    this.statusWarnings = document.getElementById('status-warnings');
    this.debugBody = document.getElementById('debugger-body');
    this.filterInput = document.getElementById('output-filter');
    this.autoCheck = document.getElementById('output-autoscroll');
    if (this.filterInput) {
      this.filterInput.addEventListener('input', () => { this.filter = this.filterInput.value.toLowerCase(); this.render(); });
    }
    if (this.autoCheck) this.autoCheck.addEventListener('change', () => { this.autoscroll = this.autoCheck.checked; });
    this.renderDebugger();
  }

  stamp() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  }

  push(text, level = 'info', extra = {}) {
    const line = { text: String(text), level, time: this.stamp(), ...extra };
    this.lines.push(line);
    if (this.lines.length > this.maxLines) this.lines.splice(0, this.lines.length - this.maxLines);
    if (level === 'err') {
      this.errors.push(line);
      if (this.errors.length > 200) this.errors.shift();
      this.renderDebugger();
    }
    if (level === 'warn') this.warnings++;
    this.appendLine(line);
    this.updateCounters();
    return line;
  }

  info(text) { return this.push(text, 'info'); }
  sys(text) { return this.push(text, 'sys'); }
  debug(text) { return this.push(text, 'debug'); }
  warn(text) { return this.push(text, 'warn'); }
  error(message, stack = '', nodeName = '') {
    const text = nodeName ? `[${nodeName}] ${message}` : message;
    return this.push(text, 'err', { stack, nodeName });
  }

  appendLine(line) {
    if (!this.el) return;
    if (this.filter && !line.text.toLowerCase().includes(this.filter)) return;
    const row = document.createElement('div');
    row.className = 'log-line ' + line.level;
    row.innerHTML = `<span class="log-time">${line.time}</span><span class="log-text"></span>`;
    row.querySelector('.log-text').textContent = line.text;
    this.el.appendChild(row);
    if (this.autoscroll) this.el.scrollTop = this.el.scrollHeight;
  }

  render() {
    if (!this.el) return;
    this.el.innerHTML = '';
    for (const line of this.lines) this.appendLine(line);
    this.el.scrollTop = this.el.scrollHeight;
  }

  clear() {
    this.lines = [];
    this.errors = [];
    this.warnings = 0;
    if (this.el) this.el.innerHTML = '';
    this.renderDebugger();
    this.updateCounters();
  }

  updateCounters() {
    const ec = this.errors.length;
    if (this.badge) {
      this.badge.textContent = ec;
      this.badge.classList.toggle('hidden', ec === 0);
    }
    if (this.statusErrors) {
      this.statusErrors.textContent = ec + (ec === 1 ? ' error' : ' errores');
      this.statusErrors.classList.toggle('has', ec > 0);
    }
    if (this.statusWarnings) {
      this.statusWarnings.textContent = this.warnings + (this.warnings === 1 ? ' aviso' : ' avisos');
      this.statusWarnings.classList.toggle('has', this.warnings > 0);
    }
  }

  renderDebugger() {
    if (!this.debugBody) return;
    if (this.errors.length === 0) {
      this.debugBody.innerHTML = `<div class="debug-empty">Sin errores. La ejecución se está desarrollando con normalidad.</div>`;
      return;
    }
    this.debugBody.innerHTML = '';
    for (const e of this.errors.slice().reverse()) {
      const card = document.createElement('div');
      card.className = 'error-card';
      const msg = document.createElement('div');
      msg.className = 'err-msg';
      msg.textContent = e.text;
      card.appendChild(msg);
      const loc = document.createElement('div');
      loc.className = 'err-loc';
      loc.textContent = (e.nodeName ? e.nodeName + ' · ' : '') + e.time + (e.stack ? ' · ' + String(e.stack).split('\n')[1]?.trim() : '');
      card.appendChild(loc);
      this.debugBody.appendChild(card);
    }
  }
}
