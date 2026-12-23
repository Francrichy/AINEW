(() => {
  const $ = id => document.getElementById(id);
  const token = () => typeof auth === 'function' ? auth() : '';
  const money = value => Number(value || 0).toLocaleString('sw-TZ');
  const date = value => value ? new Date(Number(value)).toLocaleDateString('sw-TZ') : '';
  async function refreshMusicQuota() {
    const summary = $('musicQuotaSummary');
    const buy = $('buyMusicPackage');
    const status = $('musicPackageStatus');
    if (!summary || !buy) return;
    const bearer = token();
    if (!bearer) {
      summary.textContent = 'Ingia kwenye akaunti yako kuona kifurushi na nyimbo zilizobaki.';
      buy.disabled = true;
      return;
    }
    try {
      const response = await fetch('/api/studio/music/quota', {
        headers: { Authorization: 'Bearer ' + bearer },
        cache: 'no-store'
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Imeshindikana kusoma kifurushi.');
      if (data.plan === 'paid') {
        summary.textContent = 'Kifurushi kinatumika: ' + data.remainingSongs + ' kati ya ' + data.songLimit + ' nyimbo zimebaki. Kinaisha: ' + date(data.endsAt) + '.';
        buy.textContent = 'Kifurushi kinaendelea';
        buy.disabled = true;
      } else {
        summary.textContent = 'Mpango wa bure: nyimbo ' + data.remainingSongs + ' kati ya ' + data.songLimit + ' zimebaki mwezi huu.';
        buy.textContent = 'Nunua nyimbo 30 · TZS ' + money(data.packagePriceTzs);
        buy.disabled = !data.serviceReady;
      }
      if (status && !status.textContent) status.textContent = data.serviceReady
        ? 'Unaweza kununua kifurushi kwa kutumia salio la Wallet.'
        : 'Kifurushi kitafunguliwa baada ya huduma ya Music kuwashwa.';
    } catch (error) {
      summary.textContent = error.message || 'Imeshindikana kusoma kifurushi.';
      buy.disabled = true;
    }
  }

  async function buyMusicPackage() {
    const button = $('buyMusicPackage');
    const status = $('musicPackageStatus');
    const bearer = token();
    if (!bearer) {
      if (status) status.textContent = 'Tafadhali ingia kwanza.';
      return;
    }
    if (!window.confirm('Nunua kifurushi cha Mlimani Music?\nBei: TZS 5,000\nNyimbo: 30\nMuda: siku 30\nKiasi kitakatwa kwenye Wallet yako.')) return;
    button.disabled = true;
    if (status) status.textContent = 'Tunawasha kifurushi chako...';
    try {
      const response = await fetch('/api/studio/music/purchase', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Imeshindikana kununua kifurushi.');
      if (status) status.textContent = data.message || 'Kifurushi kimewashwa.';
      await refreshMusicQuota();
    } catch (error) {
      if (status) status.textContent = error.message || 'Imeshindikana kununua kifurushi.';
      button.disabled = false;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('buyMusicPackage')?.addEventListener('click', buyMusicPackage);
    $('refreshMusicQuota')?.addEventListener('click', refreshMusicQuota);
    refreshMusicQuota();
    if (typeof window.showTab === 'function') {
      const originalShowTab = window.showTab;
      window.showTab = function(name) {
        const result = originalShowTab.apply(this, arguments);
        if (name === 'music') refreshMusicQuota();
        return result;
      };
    }
  });
})();
