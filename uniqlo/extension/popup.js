(() => {
    'use strict';

    const { storage: { local }, runtime } = globalThis.browser ?? chrome;
    const checkbox = document.getElementById('enabled');
    const status = document.getElementById('status');
    document.getElementById('version').textContent = `v${runtime.getManifest().version}`;

    local.get({ enabled: true }).then(({ enabled }) => {
        checkbox.checked = enabled;
        checkbox.disabled = false;
    }).catch(() => {
        status.textContent = '設定を読み込めませんでした。';
        status.hidden = false;
    });

    checkbox.addEventListener('change', async () => {
        const enabled = checkbox.checked;
        checkbox.disabled = true;
        status.hidden = true;

        try {
            await local.set({ enabled });
        } catch {
            checkbox.checked = !enabled;
            status.textContent = '設定を保存できませんでした。';
            status.hidden = false;
        } finally {
            checkbox.disabled = false;
        }
    });
})();
