(() => {
  const $ = id => document.getElementById(id);
  const token = () => typeof auth === 'function' ? auth() : '';
  const money = value => Number(value || 0).toLocaleString('sw-TZ');
  const date = value => value ? new Date(Number(value)).toLocaleDateString('sw-TZ') : '';
  async function refreshMusicQuota() {
    const summary = $('musicQuotaSummary');
    const status = $('musicPackageStatus');
    if (!summary) return;
    const bearer = token();
    if (!bearer) {
      summary.textContent = 'Ingia kwenye akaunti yako kuona nyimbo zilizobaki kwenye mpango wako.';
      if (status) status.textContent = 'Music hutumia mpango wako wa kawaida wa Mlimani Labs Studio.';
      return;
    }
    try {
      const response = await fetch('/api/studio/music/quota', {
        headers: { Authorization: 'Bearer ' + bearer },
        cache: 'no-store'
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Imeshindikana kusoma quota ya Music.');
      const planName = data.plan === 'admin' ? 'Admin' : (data.plan === 'paid' ? data.planName : 'Bure');
      summary.textContent = planName + ': nyimbo ' + data.remainingSongs + ' kati ya ' + data.songLimit +
        ' zimebaki' + (data.plan === 'paid' ? '. Mpango unaisha: ' + date(data.endsAt) + '.' : (data.plan === 'admin' ? '. Akaunti ya majaribio ya Admin.' : ' mwezi huu.'));
      if (status) status.textContent = data.plan === 'paid'
        ? 'Unaweza kupakua nyimbo zako bila kikomo. Music inatumia usajili wako wa ' + planName + '.'
        : 'Mpango wa bure unaruhusu nyimbo 3 kwa mwezi na download 1 tu kwa mwezi. Kwa nyimbo zaidi na downloads bila kikomo, chagua Starter (nyimbo 15), Standard (30) au Pro (50).';
    } catch (error) {
      summary.textContent = error.message || 'Imeshindikana kusoma quota ya Music.';
    }
  }
  document.addEventListener('DOMContentLoaded', () => {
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