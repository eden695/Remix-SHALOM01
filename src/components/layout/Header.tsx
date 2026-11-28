import React, { useState } from 'react';
import { Sun, Moon, ShieldCheck, Shield, Download, ArrowLeft } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { useLanguage } from '../../contexts/LanguageContext';
import { Modal } from '../common/Modal';

interface HeaderProps {
  pageTitle: string;
  showBackButton?: boolean;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
  isSecurityEnabled: boolean;
  isUnlocked: boolean;
  onLockClick: () => void;
  onGoBack: () => void;
  onGoHome: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  pageTitle,
  showBackButton = false,
  isDarkMode,
  onToggleDarkMode,
  isSecurityEnabled,
  isUnlocked,
  onLockClick,
  onGoBack,
  onGoHome,
}) => {
  const { isInstallable, isInstalled, install, isIOS } = usePWAInstall();
  const { t } = useLanguage();
  const [showIosPrompt, setShowIosPrompt] = useState(false);

  return (
    <>
      <header className="sticky top-0 z-30 w-full bg-white/95 dark:bg-[#060d1d]/95 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80 px-3 sm:px-6 pt-[env(safe-area-inset-top,0px)] min-h-[3.5rem] flex items-center justify-between gap-2 sm:gap-3">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {showBackButton ? (
            <button
              type="button"
              onClick={onGoBack}
              className="min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-100 text-xs font-bold flex items-center gap-1.5 shrink-0 transition"
              aria-label={t('header.back')}
              title={t('header.back')}
            >
              <ArrowLeft className="w-4 h-4 shrink-0" />
              <span>{t('header.back')}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onGoHome}
              className="lg:hidden w-9 h-9 rounded-lg overflow-hidden border border-amber-400/40 bg-[#0b1f42] shrink-0"
              aria-label="SHALOM"
            >
              <img
                src="./shalom_logo.jpg"
                alt="SHALOM"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover scale-[1.06]"
              />
            </button>
          )}

          <div className="min-w-0 flex-1">
            <h1 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate font-display">
              {pageTitle}
            </h1>
            <p className="text-[10px] text-slate-500 dark:text-slate-400 lg:hidden leading-none mt-0.5 truncate">
              {t('header.tagline')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {!isInstalled && isInstallable && (
            <button
              type="button"
              onClick={install}
              style={{ backgroundColor: 'var(--shalom-primary)' }}
              className="min-h-[40px] flex items-center gap-1.5 px-3 py-1.5 rounded-xl hover:opacity-95 text-white text-xs font-semibold transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('header.install')}</span>
            </button>
          )}

          {!isInstalled && isIOS && (
            <button
              type="button"
              onClick={() => setShowIosPrompt(true)}
              className="min-h-[40px] px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              + iOS
            </button>
          )}

          {isSecurityEnabled && (
            <button
              type="button"
              onClick={onLockClick}
              className={`min-h-[40px] min-w-[40px] px-2.5 rounded-xl flex items-center justify-center gap-1.5 text-xs font-semibold border transition ${
                isUnlocked
                  ? 'text-emerald-700 border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 dark:text-emerald-300'
                  : 'text-amber-700 border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 dark:text-amber-300'
              }`}
              title={t('header.lock')}
              aria-label={t('header.lock')}
            >
              {isUnlocked ? <ShieldCheck className="w-4 h-4" /> : <Shield className="w-4 h-4" />}
              <span className="hidden sm:inline">{t('header.lock')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label="Basculer le thème"
            className="w-10 h-10 rounded-xl flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200/70 dark:border-slate-800 transition"
          >
            {isDarkMode ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4 text-slate-600" />
            )}
          </button>
        </div>
      </header>

      <Modal
        isOpen={showIosPrompt}
        onClose={() => setShowIosPrompt(false)}
        title="Installer SHALOM sur iPhone / iPad"
        maxWidth="sm"
      >
        <div className="space-y-4 text-center">
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed text-left">
            1. Touchez l’icône <strong>Partager</strong> dans Safari.<br />
            2. Touchez <strong>Sur l’écran d’accueil</strong>.<br />
            3. Accédez à SHALOM directement depuis votre écran d’accueil.
          </p>
          <button
            type="button"
            onClick={() => setShowIosPrompt(false)}
            className="w-full rounded-xl bg-blue-700 py-2 text-xs font-semibold text-white hover:bg-blue-800"
          >
            Compris
          </button>
        </div>
      </Modal>
    </>
  );
};
