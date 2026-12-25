// SillyTavern 远程前端扩展 v1.2.5（零密钥公开仓库版）：
// 在扩展面板本地保存远程域名与 Bearer 密钥，自适应浅色/深色主题，支持实时额度、动态模型、远程在线更新与特殊增强版隔离控制面板
(() => {
  const EXT_KEY = 'agy_acp_ui';

  const DEFAULT_UI_SETTINGS = {
    remoteUrl: '',
    apiKey: '',
    showChatBar: true,
    autoRefreshAfterGen: true,
  };

  let lastStatus = null;
  let lastQuota = null;
  let isFetchingQuota = false;
  let isFetchingModels = false;
  let isCheckingUpdate = false;
  let isApplyingUpdate = false;
  let lastAutoRefreshAt = 0;
  let lastThemeTone = 'light';

  function getCtx() {
    return window.SillyTavern?.getContext?.() || null;
  }

  function getUiSettings() {
    const ctx = getCtx();
    if (!ctx?.extensionSettings) {
      return { ...DEFAULT_UI_SETTINGS };
    }
    if (!ctx.extensionSettings[EXT_KEY] || typeof ctx.extensionSettings[EXT_KEY] !== 'object') {
      ctx.extensionSettings[EXT_KEY] = { ...DEFAULT_UI_SETTINGS };
    }
    const cfg = ctx.extensionSettings[EXT_KEY];
    for (const [k, v] of Object.entries(DEFAULT_UI_SETTINGS)) {
      if (cfg[k] === undefined) cfg[k] = v;
    }
    return cfg;
  }

  function saveUiSettings() {
    const ctx = getCtx();
    ctx?.saveSettingsDebounced?.();
  }

  /**
   * 规范化用户输入的远程服务地址：
   * 支持填 `https://example.com`、`https://example.com/v1`、`https://example.com/api/plugins/agy-acp` 或裸域名 `example.com`。
   */
  function normalizeRemoteOrigin(raw) {
    let s = String(raw ?? '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) {
      s = `https://${s}`;
    }
    s = s.replace(/\/+$/, '');
    s = s.replace(/\/api\/plugins\/agy-acp(?:\/.*)?$/i, '');
    s = s.replace(/\/v1(?:\/chat\/completions)?$/i, '');
    return s.replace(/\/+$/, '');
  }

  function getApiBase() {
    const origin = normalizeRemoteOrigin(getUiSettings().remoteUrl);
    return origin ? `${origin}/api/plugins/agy-acp` : '';
  }

  function getDefaultBridgeUrl() {
    const origin = normalizeRemoteOrigin(getUiSettings().remoteUrl);
    return origin ? `${origin}/v1` : '';
  }

  function isConfigured() {
    return Boolean(getApiBase());
  }

  function getHeaders() {
    const cfg = getUiSettings();
    const headers = { 'Content-Type': 'application/json' };
    const key = String(cfg.apiKey || '').trim();
    if (key) {
      headers['Authorization'] = `Bearer ${key}`;
    }
    return headers;
  }

  function parseCssRgb(colorStr) {
    const m = String(colorStr || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    const a = m[4] === undefined ? 1 : Number(m[4]);
    if (![r, g, b, a].every(Number.isFinite)) return null;
    return { r, g, b, a };
  }

  function colorLuminance(rgb) {
    return 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
  }

  /**
   * 检测当前酒馆主题是浅色还是深色，确保额度条与面板柔和融入。
   */
  function detectThemeTone() {
    try {
      const candidates = [
        document.getElementById('send_form'),
        document.getElementById('form_sheld'),
        document.querySelector('.mes'),
        document.getElementById('sheld'),
        document.body,
      ].filter(Boolean);

      for (const el of candidates) {
        const bg = parseCssRgb(window.getComputedStyle(el).backgroundColor);
        if (bg && bg.a >= 0.35) {
          return colorLuminance(bg) >= 145 ? 'light' : 'dark';
        }
      }

      const textEl = document.querySelector('.mes_text') || document.body;
      const bodyColor = parseCssRgb(window.getComputedStyle(textEl).color);
      if (bodyColor) {
        return colorLuminance(bodyColor) < 140 ? 'light' : 'dark';
      }
    } catch {
      // ignore
    }
    return lastThemeTone;
  }

  /**
   * 尝试读取当前酒馆主题自己的卡片/模糊底色（如 --SmartThemeBotMesBlurTintColor / --SmartThemeBlurTintColor），
   * 且只在颜色明暗与检测到的主题明暗一致时采用，确保精准贴合浅粉/淡绿/奶白或深色主题。
   */
  function resolveThemeSurface(tone) {
    try {
      const rootStyle = window.getComputedStyle(document.documentElement);
      const varNames = [
        '--SmartThemeBotMesBlurTintColor',
        '--SmartThemeBlurTintColor',
        '--SmartThemeChatTintColor',
      ];
      for (const name of varNames) {
        const raw = rootStyle.getPropertyValue(name).trim();
        const rgb = parseCssRgb(raw);
        if (!rgb || rgb.a < 0.25) continue;
        const isLight = colorLuminance(rgb) >= 145;
        if ((tone === 'light' && isLight) || (tone === 'dark' && !isLight)) {
          const alpha = tone === 'light'
            ? Math.max(0.78, Math.min(0.94, rgb.a))
            : Math.max(0.62, Math.min(0.84, rgb.a));
          return `rgba(${Math.round(rgb.r)}, ${Math.round(rgb.g)}, ${Math.round(rgb.b)}, ${alpha.toFixed(2)})`;
        }
      }
    } catch {
      // ignore
    }
    return '';
  }

  function applyThemeTone() {
    lastThemeTone = detectThemeTone();
    const surface = resolveThemeSurface(lastThemeTone);
    const bar = document.getElementById('agy-acp-chat-bar');
    const panel = document.getElementById('agy-acp-settings-root');
    for (const el of [bar, panel]) {
      if (!el) continue;
      el.setAttribute('data-agy-theme', lastThemeTone);
      if (surface) {
        el.style.setProperty('--agy-auto-surface', surface);
      } else {
        el.style.removeProperty('--agy-auto-surface');
      }
    }
  }

  function formatCompactTierName(tierName) {
    const raw = String(tierName || '').trim();
    if (!raw) return '';
    return raw
      .replace(/^Google\s+AI\s+/i, '')
      .replace(/^Google\s+One\s+/i, '')
      .replace(/^Antigravity\s+/i, '')
      .trim() || raw;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatNumber(n) {
    const num = Number(n || 0);
    if (!Number.isFinite(num)) return '0';
    if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
    if (num >= 10_000) return `${(num / 1000).toFixed(1)}k`;
    return num.toLocaleString();
  }

  function formatResetCountdown(isoStr) {
    if (!isoStr) return '满额待触发';
    const targetMs = Date.parse(isoStr);
    if (!Number.isFinite(targetMs)) return '未知';
    const diffSec = Math.floor((targetMs - Date.now()) / 1000);
    if (diffSec <= 0) return '即将刷新';
    const days = Math.floor(diffSec / 86400);
    const hours = Math.floor((diffSec % 86400) / 3600);
    const mins = Math.floor((diffSec % 3600) / 60);
    if (days > 0) return `${days}天${hours}小时后重置`;
    if (hours > 0) return `${hours}小时${mins}分后重置`;
    return `${Math.max(1, mins)}分钟后重置`;
  }

  function pctClass(pct) {
    if (pct === null || pct === undefined) return 'mid';
    if (pct >= 50) return 'high';
    if (pct >= 20) return 'mid';
    return 'low';
  }

  function formatPct(pct) {
    if (pct === null || pct === undefined || !Number.isFinite(pct)) return '--';
    return pct === 100 ? '100%' : `${pct.toFixed(1)}%`;
  }

  function notify(type, text) {
    if (window.toastr && typeof window.toastr[type] === 'function') {
      window.toastr[type](text, 'AGY ACP');
    } else {
      console.log(`[AGY ACP][${type}]`, text);
    }
  }

  async function apiGet(path) {
    const base = getApiBase();
    if (!base) {
      throw new Error('请先在扩展面板填写远程服务地址');
    }
    const res = await fetch(`${base}${path}`, {
      method: 'GET',
      headers: getHeaders(),
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        if (j?.error?.message) msg = j.error.message;
        else if (j?.error) msg = j.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    return res.json();
  }

  async function apiPost(path, payload) {
    const base = getApiBase();
    if (!base) {
      throw new Error('请先在扩展面板填写远程服务地址');
    }
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload || {}),
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        if (j?.error?.message) msg = j.error.message;
        else if (j?.error) msg = j.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    return res.json();
  }

  function findGroupSummary(groups, keyword) {
    if (!Array.isArray(groups)) return null;
    const g = groups.find((x) => String(x?.name || '').toLowerCase().includes(keyword));
    if (!g || !Array.isArray(g.buckets)) return null;
    const b5h = g.buckets.find((b) => b.window === '5h' || String(b.id).includes('5h'));
    const bWk = g.buckets.find((b) => b.window === 'weekly' || String(b.id).includes('weekly'));
    return { name: g.name, b5h, bWk };
  }

  function renderChatBar() {
    const bar = document.getElementById('agy-acp-chat-bar');
    if (!bar) return;

    applyThemeTone();

    const uiSettings = getUiSettings();
    bar.classList.toggle('hidden', !uiSettings.showChatBar);
    if (!uiSettings.showChatBar) return;

    const configured = isConfigured();
    const running = Boolean(lastStatus?.running);
    const tierName = lastStatus?.tier?.name || lastQuota?.tier?.name || '';
    const groups = lastQuota?.groups || lastStatus?.quota?.groups || [];
    const gemini = findGroupSummary(groups, 'gemini');
    const claude = findGroupSummary(groups, 'claude');
    const lastTurn = lastStatus?.pool?.lastTurnMetrics;
    const warnCount = Array.isArray(lastStatus?.pool?.warnings) ? lastStatus.pool.warnings.length : 0;
    const hasMetrics = Boolean(running && (gemini || claude));

    let metricsHtml = '';
    if (!configured) {
      metricsHtml = '<span class="agy-acp-muted">请在「扩展 → AGY ACP」填写远程域名与密钥</span>';
    } else if (!lastStatus) {
      metricsHtml = '<span class="agy-acp-muted">正在连接远程服务...</span>';
    } else if (!running) {
      metricsHtml = `<span class="agy-acp-pct-low">未启动（${escapeHtml(lastStatus.reason || '离线')}）</span>`;
    } else if (!gemini && !claude) {
      metricsHtml = isFetchingQuota
        ? '<span class="agy-acp-muted">正在拉取额度...</span>'
        : '<span class="agy-acp-muted">点右侧刷新查看额度</span>';
    } else {
      const parts = [];
      if (gemini) {
        const p5 = gemini.b5h?.remainingPercent;
        const pw = gemini.bWk?.remainingPercent;
        const tip = `Gemini 5h: ${formatResetCountdown(gemini.b5h?.resetTime)} | 周: ${formatResetCountdown(gemini.bWk?.resetTime)}`;
        parts.push(
          `<span class="agy-acp-pill-metric" title="${escapeHtml(tip)}">Gemini ` +
            `5h <span class="agy-acp-pct-${pctClass(p5)}">${formatPct(p5)}</span>` +
            `·周 <span class="agy-acp-pct-${pctClass(pw)}">${formatPct(pw)}</span></span>`,
        );
      }
      if (claude) {
        const p5 = claude.b5h?.remainingPercent;
        const pw = claude.bWk?.remainingPercent;
        const tip = `Claude 5h: ${formatResetCountdown(claude.b5h?.resetTime)} | 周: ${formatResetCountdown(claude.bWk?.resetTime)}`;
        parts.push(
          `<span class="agy-acp-pill-metric" title="${escapeHtml(tip)}">Claude ` +
            `5h <span class="agy-acp-pct-${pctClass(p5)}">${formatPct(p5)}</span>` +
            `·周 <span class="agy-acp-pct-${pctClass(pw)}">${formatPct(pw)}</span></span>`,
        );
      }
      if (lastTurn) {
        const hitPct = Number(lastTurn.cacheHitPercent || 0);
        const hitTip = `上一轮输入: ${formatNumber(lastTurn.inputTokens)} | 缓存命中: ${formatNumber(lastTurn.cachedReadTokens)} | 输出: ${formatNumber(lastTurn.outputTokens)}（思考 ${formatNumber(lastTurn.thoughtTokens)}）`;
        parts.push(
          `<span class="agy-acp-pill-metric" title="${escapeHtml(hitTip)}">缓存 <span class="agy-acp-pct-${pctClass(hitPct)}">${hitPct}%</span></span>`,
        );
      }
      metricsHtml = parts.join('<span class="agy-acp-sep">|</span>');
    }

    const compactTier = formatCompactTierName(tierName);
    const tierHtml = compactTier
      ? `<span class="agy-acp-badge tier" title="${escapeHtml(tierName)}">${escapeHtml(compactTier)}</span>`
      : '';
    const srvCfg = lastStatus?.config || {};
    let modeHtml = '';
    if (srvCfg.promptMode === 'custom_agent') {
      modeHtml = '<span class="agy-acp-badge risk" title="高封号风险：当前启用了隔离自定义主 Agent（--agent），切勿使用主力号">Agent</span>';
    } else if (srvCfg.promptMode === 'skill') {
      modeHtml = '<span class="agy-acp-badge enhanced" title="当前启用了单会话隔离工作区 SKILL.md 增强模式">Skill</span>';
    }
    const bpmfHtml = srvCfg.bopomofoFilter
      ? '<span class="agy-acp-badge enhanced" title="已开启出站敏感词台湾注音化替换">注音</span>'
      : '';
    const warnHtml =
      warnCount > 0
        ? `<span class="agy-acp-badge off" title="存在 ${warnCount} 条耗额优化提示，请打开扩展栏 AGY ACP 面板查看">提示 ${warnCount}</span>`
        : '';

    bar.innerHTML = `
      <div class="agy-acp-bar-left">
        <span class="agy-acp-dot ${running ? 'ok' : 'off'}" title="AGY ACP 远程服务"></span>
        <span class="agy-acp-brand-label ${hasMetrics ? 'compact-hide' : ''}">AGY</span>
        ${tierHtml}
        ${modeHtml}
        ${bpmfHtml}
        ${metricsHtml}
        ${warnHtml}
      </div>
      <div class="agy-acp-bar-actions">
        <button type="button" class="agy-acp-icon-btn" id="agy-acp-bar-refresh" title="刷新 AGY 官方额度（0 Token 消耗）">
          <i class="fa-solid fa-rotate ${isFetchingQuota ? 'agy-acp-spin' : ''}"></i>
        </button>
        <button type="button" class="agy-acp-icon-btn" id="agy-acp-bar-reset" title="手动重置全部 AGY ACP 会话（改完前文或切大预设时点此同步）">
          <i class="fa-solid fa-broom"></i>
        </button>
      </div>
    `;

    document.getElementById('agy-acp-bar-refresh')?.addEventListener('click', () => {
      if (!isConfigured()) {
        notify('info', '请先打开右上角「扩展 → AGY ACP 额度与控制台 (远程)」填写远程域名与密钥。');
        return;
      }
      refreshQuota(true);
    });
    document.getElementById('agy-acp-bar-reset')?.addEventListener('click', () => {
      if (!isConfigured()) {
        notify('info', '请先配置远程服务地址与密钥。');
        return;
      }
      resetSessions('');
    });
  }

  function renderPanel() {
    applyThemeTone();

    const statusBadgeEl = document.getElementById('agy-acp-header-meta');
    const warnBox = document.getElementById('agy-acp-warn-container');
    const quotaBox = document.getElementById('agy-acp-quota-box');
    const statsBox = document.getElementById('agy-acp-stats-box');
    const sessionsBox = document.getElementById('agy-acp-sessions-box');
    const quotaTimeEl = document.getElementById('agy-acp-quota-time');

    if (statusBadgeEl) {
      if (!isConfigured()) {
        statusBadgeEl.innerHTML = '<span class="agy-acp-badge">待填写连接信息</span>';
      } else if (!lastStatus) {
        statusBadgeEl.innerHTML = '<span class="agy-acp-badge off">未连接到远程服务</span>';
      } else {
        const running = Boolean(lastStatus.running);
        const tierName = lastStatus?.tier?.name || lastQuota?.tier?.name || '';
        const upd = lastStatus?.update;
        const updCheck = upd?.lastCheck;
        let updBadge = '';
        if (upd?.pendingRestartVersion) {
          updBadge = `<span class="agy-acp-badge ok" title="服务端已完成更新，等待重启生效">待重启 v${escapeHtml(upd.pendingRestartVersion)}</span>`;
        } else if (updCheck?.ok && updCheck?.hasUpdate) {
          updBadge = `<span class="agy-acp-badge update" title="发现服务端新版本 v${escapeHtml(updCheck.latestVersion)}，可在下方一键更新">有更新 v${escapeHtml(updCheck.latestVersion)}</span>`;
        }
        const isEnhancedEdition = lastStatus?.edition === 'enhanced' || lastStatus?.pool?.edition === 'enhanced';
        statusBadgeEl.innerHTML =
          `<span class="agy-acp-badge ${running ? 'ok' : 'off'}">${running ? `在线 v${escapeHtml(lastStatus.version || '1.1.14')}` : '未运行'}</span>` +
          (isEnhancedEdition ? '<span class="agy-acp-badge enhanced">增强版</span>' : '') +
          (tierName ? `<span class="agy-acp-badge tier">${escapeHtml(tierName)}</span>` : '') +
          updBadge;
      }
    }

    const warnings = lastStatus?.pool?.warnings || [];
    if (warnBox) {
      if (warnings.length === 0) {
        warnBox.innerHTML = '';
      } else {
        warnBox.innerHTML = `
          <div class="agy-acp-warn-box">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
              <strong>省额度 / 缓存诊断提示</strong>
              <button type="button" class="agy-acp-btn" id="agy-acp-btn-clear-warn" style="padding:2px 6px;font-size:11px;">知道了</button>
            </div>
            ${warnings.map((w) => `<div class="agy-acp-warn-item">· ${escapeHtml(w.message)}</div>`).join('')}
          </div>
        `;
        document.getElementById('agy-acp-btn-clear-warn')?.addEventListener('click', async () => {
          await apiPost('/reset', { clearWarnings: true }).catch(() => {});
          await refreshStatus();
        });
      }
    }

    const quota = lastQuota || lastStatus?.quota || null;
    if (quotaTimeEl) {
      if (!isConfigured()) {
        quotaTimeEl.textContent = '待配置';
      } else if (isFetchingQuota) {
        quotaTimeEl.textContent = '正在查询...';
      } else if (quota?.fetchedAt) {
        const t = new Date(quota.fetchedAt);
        quotaTimeEl.textContent = `更新于 ${t.toLocaleTimeString()}`;
      } else {
        quotaTimeEl.textContent = '尚未拉取';
      }
    }

    if (quotaBox) {
      if (!isConfigured()) {
        quotaBox.innerHTML = '<div class="agy-acp-muted">请先在上方填写你的远程反代域名和 Bearer API 密钥并点「保存并连接」。</div>';
      } else if (!quota) {
        quotaBox.innerHTML = '<div class="agy-acp-muted">点击右上角「刷新额度」通过官方 agy /usage 查询剩余百分比（0 Token 消耗）。</div>';
      } else if (!quota.ok) {
        quotaBox.innerHTML = `<div class="agy-acp-pct-low">额度拉取失败：${escapeHtml(quota.error || '未知错误')}</div>`;
      } else if (!Array.isArray(quota.groups) || quota.groups.length === 0) {
        quotaBox.innerHTML = '<div class="agy-acp-muted">当前账号未返回分组额度数据。</div>';
      } else {
        quotaBox.innerHTML = quota.groups
          .map((g) => {
            const bucketsHtml = (g.buckets || [])
              .map((b) => {
                const label = b.window === '5h' ? '5 小时额度' : b.window === 'weekly' ? '每周额度' : b.name;
                const pct = b.remainingPercent;
                const cls = pctClass(pct);
                const resetTxt = formatResetCountdown(b.resetTime);
                const width = pct === null ? 0 : Math.max(0, Math.min(100, pct));
                return `
                  <div class="agy-acp-bucket" title="${escapeHtml(b.description || '')}">
                    <div class="agy-acp-bucket-row">
                      <span>${escapeHtml(label)}</span>
                      <span>
                        <strong class="agy-acp-pct-${cls}">${formatPct(pct)}</strong>
                        <span class="agy-acp-muted"> · ${escapeHtml(resetTxt)}</span>
                      </span>
                    </div>
                    <div class="agy-acp-bar-track">
                      <div class="agy-acp-bar-fill ${cls}" style="width:${width}%"></div>
                    </div>
                  </div>
                `;
              })
              .join('');

            return `
              <div class="agy-acp-quota-group">
                <div class="agy-acp-group-name">
                  <span>${escapeHtml(g.name)}</span>
                </div>
                ${bucketsHtml}
              </div>
            `;
          })
          .join('');
      }
    }

    const pool = lastStatus?.pool;
    const totals = pool?.totals || { turns: 0, reusedTurns: 0, inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0 };
    const lastTurn = pool?.lastTurnMetrics;
    if (statsBox) {
      const denom = (totals.inputTokens || 0) + (totals.cachedReadTokens || 0);
      const cacheRate = denom > 0 ? `${Math.round((totals.cachedReadTokens / denom) * 100)}%` : '0%';
      const lastHitTxt = lastTurn ? `${lastTurn.cacheHitPercent}% (${lastTurn.reused ? '复用' : '首轮'})` : '--';
      statsBox.innerHTML = `
        <div class="agy-acp-stat-card">
          <div class="agy-acp-stat-label">活跃会话 / 复用轮数</div>
          <div class="agy-acp-stat-val">${pool ? pool.activeSessions : 0} 个 · ${totals.reusedTurns || 0}/${totals.turns || 0} 轮</div>
        </div>
        <div class="agy-acp-stat-card">
          <div class="agy-acp-stat-label">上一轮缓存命中率</div>
          <div class="agy-acp-stat-val">${escapeHtml(lastHitTxt)}</div>
        </div>
        <div class="agy-acp-stat-card">
          <div class="agy-acp-stat-label">累计缓存读取 (cachedRead)</div>
          <div class="agy-acp-stat-val">${formatNumber(totals.cachedReadTokens)} (${cacheRate})</div>
        </div>
        <div class="agy-acp-stat-card">
          <div class="agy-acp-stat-label">累计输出 / 思考 Token</div>
          <div class="agy-acp-stat-val">${formatNumber(totals.outputTokens)} / ${formatNumber(totals.thoughtTokens)}</div>
        </div>
      `;
    }

    if (sessionsBox) {
      const list = pool?.sessions || [];
      if (list.length === 0) {
        sessionsBox.innerHTML = '<div class="agy-acp-muted">当前无活跃 ACP 会话（发送消息后自动建立并持续复用吃缓存）。</div>';
      } else {
        sessionsBox.innerHTML = list
          .map((s) => {
            const ctxUsed = s.contextWindow?.used ?? 0;
            const ctxSize = s.contextWindow?.size ?? 0;
            const ctxTxt = ctxSize > 0 ? `${formatNumber(ctxUsed)} / ${formatNumber(ctxSize)}` : '--';
            const closeKey = s.laneKey || s.chatKey;
            const modeLabel = s.promptMode
              ? s.promptMode === 'custom_agent'
                ? ' · 自定义Agent'
                : s.promptMode === 'skill'
                  ? ' · Skill'
                  : ' · 原版'
              : '';
            return `
              <div class="agy-acp-session-item">
                <div class="agy-acp-session-info">
                  <div><strong>${escapeHtml(s.model || 'default')}</strong>${escapeHtml(modeLabel)} · ${s.turnCount} 轮 ${s.busy ? '（生成中）' : ''}</div>
                  <div class="agy-acp-session-id">key: ${escapeHtml(s.chatKey)} · 上下文: ${ctxTxt}</div>
                </div>
                <button type="button" class="agy-acp-btn danger agy-acp-close-one" data-chat-key="${escapeHtml(closeKey)}">关闭</button>
              </div>
            `;
          })
          .join('');

        sessionsBox.querySelectorAll('.agy-acp-close-one').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.getAttribute('data-chat-key') || '';
            resetSessions(key);
          });
        });
      }
    }

    const uiCfg = getUiSettings();
    const remoteUrlInput = document.getElementById('agy-acp-remote-url');
    const apiKeyInput = document.getElementById('agy-acp-remote-key');
    if (remoteUrlInput && document.activeElement !== remoteUrlInput) {
      remoteUrlInput.value = String(uiCfg.remoteUrl || '');
    }
    if (apiKeyInput && document.activeElement !== apiKeyInput) {
      apiKeyInput.value = String(uiCfg.apiKey || '');
    }

    const srvCfg = lastStatus?.config;
    if (srvCfg) {
      const timeoutInput = document.getElementById('agy-acp-timeout-sec');
      const proxyInput = document.getElementById('agy-acp-proxy-url');
      const thoughtsChk = document.getElementById('agy-acp-include-thoughts');
      const inlineErrChk = document.getElementById('agy-acp-inline-errors');
      const wbDeltaChk = document.getElementById('agy-acp-wb-delta');
      const rewindRebuildChk = document.getElementById('agy-acp-rewind-rebuild');
      const keepRerollChk = document.getElementById('agy-acp-keep-reroll-cache');
      const autoRebuildChk = document.getElementById('agy-acp-auto-rebuild');
      if (timeoutInput && document.activeElement !== timeoutInput) {
        timeoutInput.value = String(srvCfg.turnTimeoutSeconds ?? 300);
      }
      if (proxyInput && document.activeElement !== proxyInput) {
        proxyInput.value = String(srvCfg.proxyUrl || '');
      }
      if (thoughtsChk) thoughtsChk.checked = Boolean(srvCfg.includeThoughts);
      if (inlineErrChk) inlineErrChk.checked = srvCfg.inlineErrors !== false;
      if (wbDeltaChk) wbDeltaChk.checked = srvCfg.injectWorldbookDelta !== false;
      if (rewindRebuildChk) rewindRebuildChk.checked = srvCfg.autoRebuildOnRewind !== false;
      if (keepRerollChk) keepRerollChk.checked = Boolean(srvCfg.keepCacheOnReroll);
      if (autoRebuildChk) autoRebuildChk.checked = Boolean(srvCfg.autoRebuildOnEdit);

      const enhancedSec = document.getElementById('agy-acp-enhanced-section');
      const supportsEnhanced =
        lastStatus?.edition === 'enhanced' ||
        lastStatus?.pool?.edition === 'enhanced' ||
        typeof srvCfg.promptMode === 'string';
      if (enhancedSec) {
        enhancedSec.style.display = supportsEnhanced ? '' : 'none';
      }

      if (supportsEnhanced) {
        const promptModeSel = document.getElementById('agy-acp-prompt-mode');
        const sanitizeChk = document.getElementById('agy-acp-sanitize-legacy');
        const bpmfChk = document.getElementById('agy-acp-bopomofo');
        const bpmfWordsEl = document.getElementById('agy-acp-bopomofo-words');
        const padChk = document.getElementById('agy-acp-padding-enabled');
        const padCharsEl = document.getElementById('agy-acp-padding-chars');
        const padCustomEl = document.getElementById('agy-acp-padding-custom');
        const extraPromptEl = document.getElementById('agy-acp-agent-extra');
        const riskBox = document.getElementById('agy-acp-agent-risk-box');

        const modeVal = srvCfg.promptMode || 'standard';
        if (promptModeSel && document.activeElement !== promptModeSel) {
          promptModeSel.value = modeVal;
        }
        if (riskBox) {
          riskBox.style.display = modeVal === 'custom_agent' ? 'block' : 'none';
        }
        if (sanitizeChk) sanitizeChk.checked = srvCfg.sanitizeLegacyJailbreaks !== false;
        if (bpmfChk) bpmfChk.checked = Boolean(srvCfg.bopomofoFilter);
        if (bpmfWordsEl && document.activeElement !== bpmfWordsEl) {
          bpmfWordsEl.value = String(srvCfg.bopomofoCustomWords || '');
        }
        if (padChk) padChk.checked = Boolean(srvCfg.promptPaddingEnabled);
        if (padCharsEl && document.activeElement !== padCharsEl) {
          padCharsEl.value = String(srvCfg.promptPaddingChars ?? 3000);
        }
        if (padCustomEl && document.activeElement !== padCustomEl) {
          padCustomEl.value = String(srvCfg.promptPaddingCustomText || '');
        }
        if (extraPromptEl && document.activeElement !== extraPromptEl) {
          extraPromptEl.value = String(srvCfg.customAgentExtraPrompt || '');
        }
      }
    }

    const modelsMetaEl = document.getElementById('agy-acp-models-meta');
    if (modelsMetaEl) {
      if (!isConfigured()) {
        modelsMetaEl.textContent = '';
      } else if (isFetchingModels) {
        modelsMetaEl.textContent = '正在实时拉取官方最新模型列表...';
      } else if (lastStatus) {
        const cnt = Number(lastStatus.modelsCount || lastStatus.models?.length || 0);
        const src =
          lastStatus.modelsSource === 'cli'
            ? '官方 CLI 实时同步'
            : lastStatus.modelsSource === 'acp_session'
              ? 'ACP 会话实时同步'
              : '兜底缓存（点下方按钮实时拉取）';
        const timeTxt = lastStatus.modelsFetchedAt
          ? ` · ${new Date(lastStatus.modelsFetchedAt).toLocaleTimeString()}`
          : '';
        modelsMetaEl.textContent = `已发现 ${cnt} 个模型 · ${src}${timeTxt}`;
      } else {
        modelsMetaEl.textContent = '';
      }
    }

    const updateBoxEl = document.getElementById('agy-acp-update-box');
    if (updateBoxEl) {
      const upd = lastStatus?.update;
      const chk = upd?.lastCheck;
      const pending = upd?.pendingRestartVersion || chk?.pendingRestartVersion || null;
      const chTxt = upd?.channel === 'enhanced' ? '特殊增强版 (enhanced)' : '官方原版 (main)';
      const modeTxt = upd?.installMode === 'git' ? 'Git 仓库' : '文件包';

      if (!isConfigured()) {
        updateBoxEl.innerHTML = '<div class="agy-acp-muted">填写并保存远程连接信息后可检测远程服务端版本。</div>';
      } else if (isApplyingUpdate || upd?.updating) {
        updateBoxEl.innerHTML =
          '<div class="agy-acp-muted">正在远程拉取最新版本、校验语法并更新服务端，请稍候...</div>';
      } else if (isCheckingUpdate) {
        updateBoxEl.innerHTML = '<div class="agy-acp-muted">正在检查远程服务端最新版本...</div>';
      } else if (pending) {
        updateBoxEl.innerHTML =
          `<div class="agy-acp-pct-high">服务端已更新至 v${escapeHtml(pending)}（当前内存运行 v${escapeHtml(lastStatus?.version || '')}）</div>` +
          '<div class="agy-acp-muted" style="margin-top:3px;">如服务端支持自动重启，稍等 5 秒点「刷新状态」即可生效；否则重启一次远程服务即可。</div>';
      } else if (chk?.ok && chk?.hasUpdate) {
        const notesHtml = chk.releaseNotes
          ? `<div class="agy-acp-update-notes">${escapeHtml(chk.releaseNotes)}</div>`
          : '';
        const linkHtml = chk.releaseUrl
          ? `<a class="agy-acp-btn" href="${escapeHtml(chk.releaseUrl)}" target="_blank" rel="noopener" style="text-decoration:none;"><i class="fa-solid fa-arrow-up-right-from-square"></i> 发布页</a>`
          : '';
        updateBoxEl.innerHTML =
          `<div><strong class="agy-acp-pct-mid">发现服务端新版本 v${escapeHtml(chk.latestVersion)}</strong> <span class="agy-acp-muted">（当前 v${escapeHtml(upd?.currentVersion || lastStatus?.version || '')} · ${escapeHtml(chTxt)} · ${escapeHtml(modeTxt)}）</span></div>` +
          notesHtml +
          '<div class="agy-acp-btn-row">' +
          `<button type="button" class="agy-acp-btn primary" id="agy-acp-btn-apply-update"><i class="fa-solid fa-cloud-arrow-down"></i> 立即在线更新服务端至 v${escapeHtml(chk.latestVersion)}</button>` +
          linkHtml +
          '</div>';
        document.getElementById('agy-acp-btn-apply-update')?.addEventListener('click', () => {
          applyPluginUpdate(chk.latestVersion);
        });
      } else if (chk?.ok) {
        const tStr = chk.checkedAt ? ` · 检查于 ${new Date(chk.checkedAt).toLocaleTimeString()}` : '';
        updateBoxEl.innerHTML =
          `<div class="agy-acp-muted">服务端已是最新版本 v${escapeHtml(upd?.currentVersion || lastStatus?.version || '')} · ${escapeHtml(chTxt)} · ${escapeHtml(modeTxt)}${escapeHtml(tStr)}</div>`;
      } else if (chk && !chk.ok && chk.error) {
        updateBoxEl.innerHTML =
          `<div class="agy-acp-pct-low">检查更新失败：${escapeHtml(chk.error)}</div>`;
      } else if (lastStatus) {
        updateBoxEl.innerHTML =
          `<div class="agy-acp-muted">当前服务端 v${escapeHtml(lastStatus.version || '')} · ${escapeHtml(chTxt)} · ${escapeHtml(modeTxt)} · 点击右上角「检查更新」在线检测</div>`;
      } else {
        updateBoxEl.innerHTML = '<div class="agy-acp-muted">等待远程服务端连接...</div>';
      }
    }

    renderChatBar();
  }

  async function refreshStatus() {
    if (!isConfigured()) {
      lastStatus = null;
      lastQuota = null;
      renderPanel();
      return;
    }
    try {
      lastStatus = await apiGet('/status');
      if (lastStatus?.quota && !lastQuota) {
        lastQuota = lastStatus.quota;
      }
    } catch {
      lastStatus = null;
    }
    renderPanel();
  }

  async function refreshQuota(force = false) {
    if (isFetchingQuota || !isConfigured()) return;
    isFetchingQuota = true;
    renderPanel();
    try {
      const data = await apiGet(`/quota${force ? '?force=1' : ''}`);
      lastQuota = data;
      if (data?.tier && lastStatus) {
        lastStatus.tier = data.tier;
      }
      if (force) {
        if (data?.cooldown) {
          notify('info', '15 秒内已刷新过额度，当前展示最新缓存。');
        } else if (data?.ok) {
          notify('success', '已更新 AGY 官方剩余额度。');
        } else {
          notify('warning', `额度刷新失败：${data?.error || '未知错误'}`);
        }
      }
    } catch (err) {
      if (force) {
        notify('error', `无法查询额度：${err.message}`);
      }
    } finally {
      isFetchingQuota = false;
      renderPanel();
    }
  }

  async function refreshModels(force = true) {
    if (isFetchingModels || !isConfigured()) return;
    isFetchingModels = true;
    renderPanel();
    try {
      const data = await apiGet(`/models${force ? '?force=1' : ''}`);
      if (lastStatus && Array.isArray(data?.models)) {
        lastStatus.models = data.models;
        lastStatus.modelsCount = data.models.length;
        lastStatus.modelsSource = data.source;
        lastStatus.modelsFetchedAt = data.fetchedAt;
      }
      if (data?.cooldown) {
        notify('info', `8 秒内刚同步过模型列表（共 ${data.models?.length || 0} 个），直接去插头面板点「连接」即可看到最新模型。`);
      } else if (data?.ok) {
        notify('success', `已同步官方最新模型（共 ${data.models?.length || 0} 个），点插头面板「连接」即可下拉选择。`);
      } else {
        notify('warning', `拉取最新模型失败：${data?.error || '请检查远程 AGY 登录与代理'}`);
      }
    } catch (err) {
      notify('error', `无法拉取模型列表：${err.message}`);
    } finally {
      isFetchingModels = false;
      renderPanel();
    }
  }

  async function checkPluginUpdate(force = true) {
    if (isCheckingUpdate || !isConfigured()) return;
    isCheckingUpdate = true;
    renderPanel();
    try {
      const data = await apiGet(`/update/check${force ? '?force=1' : ''}`);
      if (lastStatus) {
        lastStatus.update = {
          ...(lastStatus.update || {}),
          currentVersion: data.currentVersion || lastStatus.version,
          channel: data.channel || lastStatus.update?.channel || 'main',
          installMode: data.installMode || lastStatus.update?.installMode || 'git',
          pendingRestartVersion: data.pendingRestartVersion || lastStatus.update?.pendingRestartVersion || null,
          lastCheck: data,
        };
      }
      if (data?.cooldown) {
        notify('info', '15 秒内刚检查过更新，当前展示最新检测结果。');
      } else if (!data?.ok) {
        notify('warning', `检查更新失败：${data?.error || '请检查服务端网络'}`);
      } else if (data?.hasUpdate) {
        notify('success', `发现服务端新版本 v${data.latestVersion}！可在扩展面板一键更新。`);
      } else if (data?.alreadyUpdatedPendingRestart || data?.pendingRestartVersion) {
        notify('info', `服务端已更新至 v${data.pendingRestartVersion || data.latestVersion}，等待重启生效。`);
      } else {
        notify('success', `远程服务端已是最新版本 v${data.latestVersion}。`);
      }
    } catch (err) {
      notify('error', `检查更新失败：${err.message}`);
    } finally {
      isCheckingUpdate = false;
      renderPanel();
    }
  }

  async function applyPluginUpdate(targetVersion = '') {
    if (isApplyingUpdate || !isConfigured()) return;
    const ok = window.confirm(
      `确认在线更新远程 AGY ACP 服务端${targetVersion ? `至 v${targetVersion}` : ''}吗？\n\n` +
        '更新过程会自动从官方 GitHub 拉取代码、执行语法预检（失败自动回滚），完整保留你的配置与日志，并在完成后自动重启服务端。',
    );
    if (!ok) return;

    isApplyingUpdate = true;
    renderPanel();
    try {
      const res = await apiPost('/update/apply', { autoRestart: true });
      if (res?.ok && res?.updated) {
        notify('success', res.message || `已更新至 v${res.updatedVersion}，正在平滑重启服务端...`);
        if (res.autoRestarting) {
          setTimeout(() => {
            refreshStatus();
          }, 5500);
        } else {
          await refreshStatus();
        }
      } else if (res?.ok) {
        notify('info', res.message || '当前已是最新版本。');
        await refreshStatus();
      } else {
        notify('error', `在线更新失败：${res?.error || '未知错误'}`);
        await refreshStatus();
      }
    } catch (err) {
      notify('error', `在线更新异常：${err.message}`);
    } finally {
      isApplyingUpdate = false;
      renderPanel();
    }
  }

  async function resetSessions(chatKey = '') {
    try {
      const res = await apiPost('/reset', chatKey ? { chatKey } : {});
      notify('success', chatKey ? `已关闭会话 ${chatKey}` : `已重置全部活跃会话（共 ${res.closedCount || 0} 个）`);
      await refreshStatus();
    } catch (err) {
      notify('error', `重置会话失败：${err.message}`);
    }
  }

  async function pushServerConfig(patch) {
    try {
      const res = await apiPost('/config', patch);
      if (lastStatus && res?.config) {
        lastStatus.config = res.config;
      }
      notify('success', '运行期参数已生效（无需重启）。');
      renderPanel();
    } catch (err) {
      notify('error', `更新配置失败：${err.message}`);
    }
  }

  function quickFillBridgeEndpoint() {
    const rawUrl = getDefaultBridgeUrl() || lastStatus?.bridgeUrl || '';
    if (!rawUrl) {
      notify('warning', '请先在上方填写远程反代域名并保存。');
      return;
    }
    const url = rawUrl.replace(/\/chat\/completions\/?$/i, '');
    const $mainApi = window.jQuery?.('#main_api');
    const $source = window.jQuery?.('#chat_completion_source');
    const $customUrl = window.jQuery?.('#custom_api_url_text');

    if ($mainApi?.length) {
      $mainApi.val('openai').trigger('change');
    }
    if ($source?.length) {
      $source.val('custom').trigger('change');
    }
    if ($customUrl?.length) {
      $customUrl.val(url).trigger('input').trigger('change');
    }

    const fcOn = window.jQuery?.('#openai_function_calling')?.prop('checked');
    setTimeout(() => {
      window.jQuery?.('#api_button_openai')?.trigger('click');
    }, 150);

    notify(
      'success',
      fcOn
        ? `已填入 ${url} 并触发连接（检测到开启了函数调用，如非输出封装预设建议关闭以防偷跑耗额）。`
        : `已填入 ${url} 并触发连接（首次请确认插头面板里的 API 密钥已填写）。`,
    );
  }

  function mountChatBar() {
    if (document.getElementById('agy-acp-chat-bar')) return;
    const target = document.getElementById('form_sheld') || document.getElementById('send_form');
    if (!target) return;

    const bar = document.createElement('div');
    bar.id = 'agy-acp-chat-bar';
    target.insertBefore(bar, target.firstChild);
    renderChatBar();
  }

  function mountSettingsDrawer() {
    if (document.getElementById('agy-acp-settings-root')) return;
    const container =
      document.getElementById('extensions_settings2') ||
      document.getElementById('extensions_settings');
    if (!container) return;

    const uiSettings = getUiSettings();
    const wrapper = document.createElement('div');
    wrapper.id = 'agy-acp-settings-root';
    wrapper.className = 'agy-acp-panel';
    wrapper.innerHTML = `
      <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
          <b>AGY ACP 额度与控制台 (远程) <span id="agy-acp-header-meta" class="agy-acp-header-meta"></span></b>
          <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
          <div id="agy-acp-warn-container"></div>

          <div class="agy-acp-section">
            <div class="agy-acp-section-head">
              <span class="agy-acp-section-title">远程服务连接（仅存在本机）</span>
            </div>
            <div class="agy-acp-config-stack" style="margin-top:0;">
              <span>远程反代域名（例: https://acp.example.com）</span>
              <div class="agy-acp-proxy-row">
                <input id="agy-acp-remote-url" class="text_pole" type="url" placeholder="https://你的反代域名" value="${escapeHtml(uiSettings.remoteUrl)}" />
              </div>
              <span style="margin-top:4px;">Bearer API 密钥</span>
              <div class="agy-acp-proxy-row">
                <input id="agy-acp-remote-key" class="text_pole" type="password" placeholder="sk-agy-..." value="${escapeHtml(uiSettings.apiKey)}" />
                <button type="button" class="agy-acp-btn" id="agy-acp-btn-toggle-key" title="显示或隐藏密钥">
                  <i class="fa-solid fa-eye"></i>
                </button>
              </div>
              <div class="agy-acp-btn-row" style="margin-top:4px;">
                <button type="button" class="agy-acp-btn primary" id="agy-acp-btn-save-remote">
                  <i class="fa-solid fa-floppy-disk"></i> 保存并连接
                </button>
              </div>
            </div>
          </div>

          <div class="agy-acp-section">
            <div class="agy-acp-section-head">
              <span class="agy-acp-section-title">官方实时剩余额度</span>
              <div style="display:flex;align-items:center;gap:6px;">
                <span id="agy-acp-quota-time" class="agy-acp-muted">加载中...</span>
                <button type="button" class="agy-acp-btn primary" id="agy-acp-btn-refresh-quota">
                  <i class="fa-solid fa-rotate"></i> 刷新额度
                </button>
              </div>
            </div>
            <div id="agy-acp-quota-box"></div>
          </div>

          <div class="agy-acp-section">
            <div class="agy-acp-section-head">
              <span class="agy-acp-section-title">会话与缓存监控</span>
              <button type="button" class="agy-acp-btn" id="agy-acp-btn-refresh-status">
                <i class="fa-solid fa-arrows-rotate"></i> 刷新状态
              </button>
            </div>
            <div id="agy-acp-stats-box" class="agy-acp-stats-grid"></div>
            <div id="agy-acp-sessions-box" class="agy-acp-session-list"></div>
            <div id="agy-acp-models-meta" class="agy-acp-muted" style="margin-top:6px;"></div>
            <div class="agy-acp-btn-row">
              <button type="button" class="agy-acp-btn primary" id="agy-acp-btn-fill-url">
                <i class="fa-solid fa-plug"></i> 一键填入远程桥端点并连接
              </button>
              <button type="button" class="agy-acp-btn" id="agy-acp-btn-refresh-models" title="免更新插件实时拉取谷歌最新上线模型（如 Helium 等）">
                <i class="fa-solid fa-list-check"></i> 刷新最新模型
              </button>
              <button type="button" class="agy-acp-btn danger" id="agy-acp-btn-reset-all">
                <i class="fa-solid fa-broom"></i> 重置全部 ACP 会话
              </button>
            </div>
          </div>

          <div class="agy-acp-section">
            <div class="agy-acp-section-head">
              <span class="agy-acp-section-title">远程服务端版本与在线更新</span>
              <button type="button" class="agy-acp-btn" id="agy-acp-btn-check-update">
                <i class="fa-solid fa-cloud-arrow-down"></i> 检查更新
              </button>
            </div>
            <div id="agy-acp-update-box"></div>
          </div>

          <div class="agy-acp-section">
            <div class="agy-acp-section-head">
              <span class="agy-acp-section-title">省流保缓存与桥接参数</span>
            </div>
            <label class="checkbox_label" for="agy-acp-show-chatbar">
              <input id="agy-acp-show-chatbar" type="checkbox" ${uiSettings.showChatBar ? 'checked' : ''} />
              <span>在聊天输入框上方显示轻量额度与缓存命中条</span>
            </label>
            <label class="checkbox_label" for="agy-acp-auto-refresh">
              <input id="agy-acp-auto-refresh" type="checkbox" ${uiSettings.autoRefreshAfterGen ? 'checked' : ''} />
              <span>每次对话结束后自动同步状态与额度（60 秒防抖）</span>
            </label>
            <label class="checkbox_label" for="agy-acp-wb-delta">
              <input id="agy-acp-wb-delta" type="checkbox" checked />
              <span>增量补充新触发的绿灯世界书段落（自动过滤时间微变与超大块）</span>
            </label>
            <label class="checkbox_label" for="agy-acp-rewind-rebuild">
              <input id="agy-acp-rewind-rebuild" type="checkbox" checked />
              <span>删楼 / 撤回改词时自动重置会话记忆（防记住已删剧情，正常续聊不破缓存）</span>
            </label>
            <label class="checkbox_label" for="agy-acp-keep-reroll-cache">
              <input id="agy-acp-keep-reroll-cache" type="checkbox" />
              <span>纯点重 Roll 时保留会话省额度（自动加作废草稿防串戏指令，Pro 号推荐开启）</span>
            </label>
            <label class="checkbox_label" for="agy-acp-auto-rebuild">
              <input id="agy-acp-auto-rebuild" type="checkbox" />
              <span>连更早历史楼层的字词微变也强制重建（深度注入/自动隐藏插件请勿勾选）</span>
            </label>
            <label class="checkbox_label" for="agy-acp-inline-errors">
              <input id="agy-acp-inline-errors" type="checkbox" checked />
              <span>报错或工具拦截时在楼层内显示说明（防静默空回）</span>
            </label>
            <label class="checkbox_label" for="agy-acp-include-thoughts">
              <input id="agy-acp-include-thoughts" type="checkbox" />
              <span>将模型思考流（agent_thought_chunk）拼入正文输出</span>
            </label>
            <div class="agy-acp-config-row">
              <span>单轮生成超时秒数（万字大卡建议 300）</span>
              <div style="display:flex;align-items:center;gap:6px;">
                <input id="agy-acp-timeout-sec" class="text_pole" type="number" min="30" max="900" value="300" />
                <button type="button" class="agy-acp-btn" id="agy-acp-btn-save-timeout">应用</button>
              </div>
            </div>
            <div class="agy-acp-config-stack">
              <span>服务端 AGY 子进程代理覆盖（VPS 已配 systemd 代理时建议留空）</span>
              <div class="agy-acp-proxy-row">
                <input id="agy-acp-proxy-url" class="text_pole" type="text" placeholder="留空使用服务端默认代理环境" />
                <button type="button" class="agy-acp-btn" id="agy-acp-btn-save-proxy">应用</button>
              </div>
            </div>
          </div>

          <div class="agy-acp-section" id="agy-acp-enhanced-section" style="display:none;">
            <div class="agy-acp-section-head">
              <span class="agy-acp-section-title">特殊增强版功能（破甲 / 注音 / 固定缓冲填充）</span>
              <span class="agy-acp-badge enhanced">隔离运行</span>
            </div>
            <div class="agy-acp-muted" style="margin-bottom:6px;">
              全部增强项仅作用于单会话隔离目录 workspaces/，绝不修改全局 ~/.gemini/config/。调整后下一轮自动平滑重建生效，之后继续保持 85%+ 缓存命中。
            </div>
            <div class="agy-acp-config-stack" style="margin-top:4px;">
              <span>提示词注入模式（保号建议保持官方原版）</span>
              <select id="agy-acp-prompt-mode" class="text_pole agy-acp-select">
                <option value="standard">官方原版安全模式（默认 · 最低风控）</option>
                <option value="skill">工作区 Skill 增强模式（保留官方 Agent · 低风控）</option>
                <option value="custom_agent">自定义主 Agent 模式（高封号风险 · 仅限测试小号）</option>
              </select>
            </div>
            <div id="agy-acp-agent-risk-box" class="agy-acp-danger-box" style="display:none;">
              <strong>高封号风险警告：</strong>「自定义主 Agent 模式」会通过 <code>--agent</code> 剥离官方默认编程提示词。社区已有多起配合桥接 2 天内封号或限权的真实案例，<strong>严禁主力号使用，请仅用测试小号并自担风控后果！</strong>
            </div>
            <label class="checkbox_label" for="agy-acp-sanitize-legacy" style="margin-top:8px;">
              <input id="agy-acp-sanitize-legacy" type="checkbox" checked />
              <span>自动清洗冲突旧破限词（移除 [Reset Role] / Two models take turns 防死循环）</span>
            </label>
            <label class="checkbox_label" for="agy-acp-bopomofo">
              <input id="agy-acp-bopomofo" type="checkbox" />
              <span>开启出站敏感词台湾注音化（自动保护 &lt;update&gt; / &lt;meow_FM&gt; / HTML 标签与代码块）</span>
            </label>
            <div class="agy-acp-config-stack">
              <span>自定义注音扩展词条（可选，逗号或换行分隔，支持「词」或「原词=自定义替换」）</span>
              <textarea id="agy-acp-bopomofo-words" class="text_pole agy-acp-textarea" placeholder="留空仅使用内置 100+ 高频敏感词表；例：束缚, 专有名词=ㄓㄨㄢ ㄧㄡˇ"></textarea>
            </div>
            <label class="checkbox_label" for="agy-acp-padding-enabled" style="margin-top:8px;">
              <input id="agy-acp-padding-enabled" type="checkbox" />
              <span>开启首轮固定上下文缓冲填充（仅首轮注入确定性前缀，续聊 0 重复不破缓存）</span>
            </label>
            <div class="agy-acp-config-row">
              <span>缓冲填充目标字数（500 ~ 20000，默认 3000）</span>
              <input id="agy-acp-padding-chars" class="text_pole" type="number" min="500" max="20000" value="3000" />
            </div>
            <div class="agy-acp-config-stack">
              <span>自定义缓冲填充文本（可选；留空自动使用内置原创中性科普散文）</span>
              <textarea id="agy-acp-padding-custom" class="text_pole agy-acp-textarea" placeholder="留空即可使用内置原创科普散文；也可粘贴你偏好的中性背景文本"></textarea>
            </div>
            <div class="agy-acp-config-stack">
              <span>Skill / 自定义 Agent 附加指令（可选；仅在 Skill 或自定义主 Agent 模式下生效）</span>
              <textarea id="agy-acp-agent-extra" class="text_pole agy-acp-textarea" placeholder="留空使用内置通用去猫娘 RP 模板"></textarea>
            </div>
            <div class="agy-acp-btn-row">
              <button type="button" class="agy-acp-btn primary" id="agy-acp-btn-save-enhanced">
                <i class="fa-solid fa-floppy-disk"></i> 保存并应用增强文本与字数配置
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    container.appendChild(wrapper);
    applyThemeTone();

    const saveRemoteSettings = async () => {
      const cfg = getUiSettings();
      const rawUrl = String(document.getElementById('agy-acp-remote-url')?.value ?? '').trim();
      const rawKey = String(document.getElementById('agy-acp-remote-key')?.value ?? '').trim();
      const normalized = normalizeRemoteOrigin(rawUrl);
      cfg.remoteUrl = normalized;
      cfg.apiKey = rawKey;
      saveUiSettings();
      lastStatus = null;
      lastQuota = null;
      if (!normalized) {
        notify('info', '已清空远程地址。');
        renderPanel();
        return;
      }
      notify('info', `已保存远程地址 ${normalized}，正在连接...`);
      await refreshStatus();
      if (lastStatus?.running) {
        notify('success', '已成功连接到远程 AGY ACP 服务！');
        await refreshQuota(false);
      } else {
        notify('warning', '暂未连上远程服务，请核对域名与 Bearer API 密钥是否正确。');
      }
    };

    document.getElementById('agy-acp-btn-save-remote')?.addEventListener('click', saveRemoteSettings);
    document.getElementById('agy-acp-btn-toggle-key')?.addEventListener('click', () => {
      const input = document.getElementById('agy-acp-remote-key');
      const icon = document.querySelector('#agy-acp-btn-toggle-key i');
      if (!input) return;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      if (icon) {
        icon.className = showing ? 'fa-solid fa-eye' : 'fa-solid fa-eye-slash';
      }
    });

    document.getElementById('agy-acp-btn-refresh-quota')?.addEventListener('click', () => refreshQuota(true));
    document.getElementById('agy-acp-btn-refresh-status')?.addEventListener('click', () => refreshStatus());
    document.getElementById('agy-acp-btn-fill-url')?.addEventListener('click', () => quickFillBridgeEndpoint());
    document.getElementById('agy-acp-btn-refresh-models')?.addEventListener('click', () => refreshModels(true));
    document.getElementById('agy-acp-btn-check-update')?.addEventListener('click', () => checkPluginUpdate(true));
    document.getElementById('agy-acp-btn-reset-all')?.addEventListener('click', () => resetSessions(''));

    document.getElementById('agy-acp-show-chatbar')?.addEventListener('change', (e) => {
      const cfg = getUiSettings();
      cfg.showChatBar = Boolean(e.target.checked);
      saveUiSettings();
      renderChatBar();
    });

    document.getElementById('agy-acp-auto-refresh')?.addEventListener('change', (e) => {
      const cfg = getUiSettings();
      cfg.autoRefreshAfterGen = Boolean(e.target.checked);
      saveUiSettings();
    });

    document.getElementById('agy-acp-wb-delta')?.addEventListener('change', (e) => {
      pushServerConfig({ injectWorldbookDelta: Boolean(e.target.checked) });
    });

    document.getElementById('agy-acp-rewind-rebuild')?.addEventListener('change', (e) => {
      pushServerConfig({ autoRebuildOnRewind: Boolean(e.target.checked) });
    });

    document.getElementById('agy-acp-keep-reroll-cache')?.addEventListener('change', (e) => {
      pushServerConfig({ keepCacheOnReroll: Boolean(e.target.checked) });
    });

    document.getElementById('agy-acp-auto-rebuild')?.addEventListener('change', (e) => {
      pushServerConfig({ autoRebuildOnEdit: Boolean(e.target.checked) });
    });

    document.getElementById('agy-acp-inline-errors')?.addEventListener('change', (e) => {
      pushServerConfig({ inlineErrors: Boolean(e.target.checked) });
    });

    document.getElementById('agy-acp-include-thoughts')?.addEventListener('change', (e) => {
      pushServerConfig({ includeThoughts: Boolean(e.target.checked) });
    });

    document.getElementById('agy-acp-btn-save-timeout')?.addEventListener('click', () => {
      const val = Number(document.getElementById('agy-acp-timeout-sec')?.value || 300);
      pushServerConfig({ turnTimeoutSeconds: val });
    });

    const saveProxy = () => {
      const val = String(document.getElementById('agy-acp-proxy-url')?.value ?? '').trim();
      pushServerConfig({ proxyUrl: val });
    };
    document.getElementById('agy-acp-btn-save-proxy')?.addEventListener('click', saveProxy);
    document.getElementById('agy-acp-proxy-url')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveProxy();
      }
    });

    document.getElementById('agy-acp-prompt-mode')?.addEventListener('change', (e) => {
      const nextMode = String(e.target.value || 'standard');
      const prevMode = lastStatus?.config?.promptMode || 'standard';
      if (nextMode === 'custom_agent' && prevMode !== 'custom_agent') {
        const ok = window.confirm(
          '【高封号风险确认】\n\n自定义主 Agent 模式会剥离 AGY 官方默认编程提示词，社区已有多起配合桥接 2 天内封号或限权的案例。\n\n请确认你当前使用的是独立测试小号（而非主力号），并自愿承担账号风控风险。确定开启吗？',
        );
        if (!ok) {
          e.target.value = prevMode;
          return;
        }
      }
      const riskBox = document.getElementById('agy-acp-agent-risk-box');
      if (riskBox) riskBox.style.display = nextMode === 'custom_agent' ? 'block' : 'none';
      pushServerConfig({ promptMode: nextMode });
    });

    document.getElementById('agy-acp-sanitize-legacy')?.addEventListener('change', (e) => {
      pushServerConfig({ sanitizeLegacyJailbreaks: Boolean(e.target.checked) });
    });

    document.getElementById('agy-acp-bopomofo')?.addEventListener('change', (e) => {
      pushServerConfig({ bopomofoFilter: Boolean(e.target.checked) });
    });

    document.getElementById('agy-acp-padding-enabled')?.addEventListener('change', (e) => {
      pushServerConfig({ promptPaddingEnabled: Boolean(e.target.checked) });
    });

    document.getElementById('agy-acp-btn-save-enhanced')?.addEventListener('click', () => {
      const padChars = Number(document.getElementById('agy-acp-padding-chars')?.value || 3000);
      const bopomofoCustomWords = String(document.getElementById('agy-acp-bopomofo-words')?.value ?? '');
      const promptPaddingCustomText = String(document.getElementById('agy-acp-padding-custom')?.value ?? '');
      const customAgentExtraPrompt = String(document.getElementById('agy-acp-agent-extra')?.value ?? '');
      pushServerConfig({
        promptPaddingChars: padChars,
        bopomofoCustomWords,
        promptPaddingCustomText,
        customAgentExtraPrompt,
      });
    });
  }

  function bindEvents() {
    const ctx = getCtx();
    const es = ctx?.eventSource;
    const types = ctx?.eventTypes || ctx?.event_types;
    if (!es || !types) return;

    const onGenDone = () => {
      if (!isConfigured()) return;
      refreshStatus();
      const cfg = getUiSettings();
      if (cfg.autoRefreshAfterGen && Date.now() - lastAutoRefreshAt > 60_000) {
        lastAutoRefreshAt = Date.now();
        refreshQuota(false);
      }
    };

    if (types.GENERATION_ENDED) {
      es.on(types.GENERATION_ENDED, onGenDone);
    }
    if (types.MESSAGE_RECEIVED) {
      es.on(types.MESSAGE_RECEIVED, () => {
        if (isConfigured()) refreshStatus();
      });
    }
    if (types.SETTINGS_UPDATED) {
      es.on(types.SETTINGS_UPDATED, () => {
        applyThemeTone();
      });
    }
  }

  function observeThemeChanges() {
    if (typeof MutationObserver !== 'function') return;
    const obs = new MutationObserver(() => {
      applyThemeTone();
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    if (document.body) {
      obs.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
    }
  }

  function init() {
    mountSettingsDrawer();
    mountChatBar();
    bindEvents();
    observeThemeChanges();
    setTimeout(applyThemeTone, 400);
    if (isConfigured()) {
      refreshStatus().then(() => {
        if (lastStatus?.running && !lastQuota) {
          refreshQuota(false);
        }
      });
    } else {
      renderPanel();
    }
  }

  if (window.jQuery) {
    window.jQuery(() => {
      init();
    });
  } else {
    window.addEventListener('DOMContentLoaded', init);
  }
})();
