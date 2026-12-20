const { contextBridge } = require('electron');

// Clear any stale per-process session token once per desktop launch while preserving user settings
try {
  if (typeof window !== 'undefined' && window.sessionStorage && window.localStorage) {
    if (!window.sessionStorage.getItem('__jobstrider_auth_init__')) {
      window.localStorage.removeItem('jobstrider_token');
      window.localStorage.removeItem('job_ops_token');
      window.sessionStorage.setItem('__jobstrider_auth_init__', '1');
    }
  }
} catch {}

contextBridge.exposeInMainWorld('__JOBSTRIDER_DESKTOP__', {
  isDesktop: true,
  platform: process.platform,
  version: '4.1.3',
});
