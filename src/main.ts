import './styles.css';
import { GameController } from './ui/gameController';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function setupInstallPrompt(): void {
  const installBtn = document.getElementById('install-pwa-btn') as HTMLButtonElement | null;
  if (!installBtn) return;

  let deferredPrompt: BeforeInstallPromptEvent | null = null;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    installBtn.hidden = false;
  });

  installBtn.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      installBtn.hidden = true;
    }
    deferredPrompt = null;
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installBtn.hidden = true;
  });
}

function bootstrap(): void {
  const getEl = <T extends HTMLElement>(id: string): T => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Missing DOM element #${id}`);
    return el as T;
  };

  setupInstallPrompt();

  new GameController({
    boardRoot: getEl('tavla-board-root'),
    statusBanner: getEl('status-banner'),
    playerScoreEl: getEl('player-score'),
    aiScoreEl: getEl('ai-score'),
    matchTargetEl: getEl('match-target'),
    playerPipEl: getEl('player-pip'),
    aiPipEl: getEl('ai-pip'),
    handLabelEl: getEl('hand-label'),
    rollBtn: getEl<HTMLButtonElement>('roll-btn'),
    undoBtn: getEl<HTMLButtonElement>('undo-btn'),
    confirmBtn: getEl<HTMLButtonElement>('confirm-btn'),
    difficultySelect: getEl<HTMLSelectElement>('difficulty-select'),
    settingsBtn: getEl<HTMLButtonElement>('settings-btn'),
    newMatchBtn: getEl<HTMLButtonElement>('new-match-btn'),
    rulesBtn: getEl<HTMLButtonElement>('rules-btn'),
    settingsDialog: getEl<HTMLDialogElement>('settings-dialog'),
    resultDialog: getEl<HTMLDialogElement>('result-dialog'),
    rulesDialog: getEl<HTMLDialogElement>('rules-dialog'),
    soundToggle: getEl<HTMLInputElement>('sound-toggle'),
    hapticsToggle: getEl<HTMLInputElement>('haptics-toggle'),
    autoEndToggle: getEl<HTMLInputElement>('auto-end-toggle'),
    matchTargetSelect: getEl<HTMLSelectElement>('match-target-select'),
    statsSummaryEl: getEl('stats-summary'),
    resetStatsBtn: getEl<HTMLButtonElement>('reset-stats-btn'),
    resultTitleEl: getEl('result-title'),
    resultBodyEl: getEl('result-body'),
    nextHandBtn: getEl<HTMLButtonElement>('next-hand-btn'),
    newMatchFromResultBtn: getEl<HTMLButtonElement>('new-match-result-btn'),
  });

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Ignore registration error in unsupported contexts
      });
    });
  }
}

bootstrap();
