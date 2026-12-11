'use strict';

// Installation is optional; never cache the authenticated app or ledger.
const installSection = document.getElementById('install-app');
const installButton = document.getElementById('install-button');
const installHelp = document.getElementById('install-help');
const standalone = window.matchMedia('(display-mode: standalone)');
let installPrompt = null;

function updateInstallState() {
  installSection.hidden = standalone.matches || navigator.standalone === true;
}
updateInstallState();
standalone.addEventListener('change', updateInstallState);

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  installButton.hidden = false;
});
installButton.addEventListener('click', async () => {
  if (!installPrompt) return;
  const prompt = installPrompt;
  installPrompt = null;
  installButton.hidden = true;
  try {
    await prompt.prompt();
    await prompt.userChoice;
  } catch {
    installHelp.textContent = 'Obriu el menú del navegador i trieu «Instal·la l’aplicació» o «Afegeix a la pantalla d’inici».';
  }
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  installSection.hidden = true;
});

if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      .catch((error) => console.warn('No s’ha pogut activar la instal·lació de l’app:', error));
  });
}
