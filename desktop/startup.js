const message = document.getElementById('startup-message');
const progress = document.getElementById('startup-progress');
window.sylonStartup.observe(status => {
  message.textContent = typeof status.message === 'string' ? status.message : 'Opening Sylon…';
  progress.hidden = status.state !== 'downloading' || !Number.isFinite(status.percent);
  if (!progress.hidden) progress.value = status.percent;
});
