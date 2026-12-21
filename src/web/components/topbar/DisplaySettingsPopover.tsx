import { Minus, Moon, Plus, SlidersHorizontal, Sun } from 'lucide-react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  DiffBgIntensity,
  DiffIndicatorsMode,
  LineDiffTypeMode,
  MinimapMode,
  ThemeMode,
} from '../../../shared/types.js';
import { type AppLocale, setAppLocale } from '../../i18n.js';
import type { DiffDisplayOptions } from '../../preferences.js';

interface DisplaySettingsPopoverProps {
  open: boolean;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  theme: ThemeMode;
  activeLocale: AppLocale;
  diffOptions: DiffDisplayOptions;
  onToggle: () => void;
  onSetTheme: (theme: ThemeMode) => void;
  onUpdateDiffOptions: (patch: Partial<DiffDisplayOptions>) => void;
}

export const DisplaySettingsPopover: React.FC<DisplaySettingsPopoverProps> = ({
  open,
  popoverRef,
  theme,
  activeLocale,
  diffOptions,
  onToggle,
  onSetTheme,
  onUpdateDiffOptions,
}) => {
  const { t } = useTranslation();
  const bgEnabled = diffOptions.bgIntensity !== 'off';

  return (
    <div className="popover-anchor" ref={popoverRef}>
      <button
        type="button"
        className={`vs-icon-btn ${open ? 'active' : ''}`}
        onClick={onToggle}
        title={t('topbar.diffOptionsTitle')}
        aria-label={t('topbar.diffOptionsTitle')}
        aria-expanded={open}
        data-testid="diff-options-btn"
      >
        <SlidersHorizontal size={14} strokeWidth={1.5} />
      </button>

      {open && (
        <div className="popover diff-options-popover" data-testid="diff-options-popover">
          <div className="opt-row">
            <span>{t('topbar.options.wrapLines')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={diffOptions.overflow === 'wrap'}
              className={`toggle-switch ${diffOptions.overflow === 'wrap' ? 'on' : ''}`}
              onClick={() =>
                onUpdateDiffOptions({
                  overflow: diffOptions.overflow === 'wrap' ? 'scroll' : 'wrap',
                })
              }
            />
          </div>

          <div className="opt-row">
            <span>{t('topbar.options.lineNumbers')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={diffOptions.showLineNumbers}
              className={`toggle-switch ${diffOptions.showLineNumbers ? 'on' : ''}`}
              onClick={() =>
                onUpdateDiffOptions({
                  showLineNumbers: !diffOptions.showLineNumbers,
                })
              }
            />
          </div>

          <div className="opt-row">
            <span>{t('topbar.options.lineBackground')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={bgEnabled}
              className={`toggle-switch ${bgEnabled ? 'on' : ''}`}
              onClick={() =>
                onUpdateDiffOptions({
                  bgIntensity: bgEnabled ? 'off' : 'subtle',
                })
              }
            />
          </div>

          {bgEnabled && (
            <div className="opt-subrow">
              <div className="mini-segmented full">
                {(
                  [
                    ['subtle', t('topbar.options.bgSubtle')],
                    ['normal', t('topbar.options.bgNormal')],
                    ['strong', t('topbar.options.bgStrong')],
                  ] as Array<[DiffBgIntensity, string]>
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className={`mini-seg-btn ${diffOptions.bgIntensity === val ? 'active' : ''}`}
                    onClick={() => onUpdateDiffOptions({ bgIntensity: val })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="opt-row">
            <span>{t('topbar.options.minimap')}</span>
            <div className="mini-segmented">
              {(
                [
                  ['auto', t('topbar.options.minimapAuto')],
                  ['always', t('topbar.options.minimapAlways')],
                  ['off', t('topbar.options.minimapOff')],
                ] as Array<[MinimapMode, string]>
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`mini-seg-btn ${diffOptions.minimap === val ? 'active' : ''}`}
                  onClick={() => onUpdateDiffOptions({ minimap: val })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="popover-divider" />

          <div className="opt-row">
            <span>{t('topbar.options.indicators')}</span>
            <div className="mini-segmented">
              {(
                [
                  ['bars', t('topbar.options.indicatorsBars')],
                  ['classic', t('topbar.options.indicatorsClassic')],
                  ['none', t('topbar.options.indicatorsNone')],
                ] as Array<[DiffIndicatorsMode, string]>
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`mini-seg-btn ${diffOptions.diffIndicators === val ? 'active' : ''}`}
                  onClick={() => onUpdateDiffOptions({ diffIndicators: val })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="opt-row-col">
            <span className="opt-label">{t('topbar.options.inlineDiff')}</span>
            <div className="mini-segmented full">
              {(
                [
                  ['word-alt', t('topbar.options.inlineSmart')],
                  ['word', t('topbar.options.inlineWord')],
                  ['char', t('topbar.options.inlineChar')],
                  ['none', t('topbar.options.inlineNone')],
                ] as Array<[LineDiffTypeMode, string]>
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`mini-seg-btn ${diffOptions.lineDiffType === val ? 'active' : ''}`}
                  onClick={() => onUpdateDiffOptions({ lineDiffType: val })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="opt-row">
            <span>{t('topbar.options.tabSize')}</span>
            <div className="stepper">
              <button
                type="button"
                className="stepper-btn"
                onClick={() =>
                  onUpdateDiffOptions({
                    tabSize: Math.max(1, diffOptions.tabSize - 1),
                  })
                }
                aria-label={t('topbar.options.decreaseTabSize')}
              >
                <Minus size={11} />
              </button>
              <span className="stepper-val">{diffOptions.tabSize}</span>
              <button
                type="button"
                className="stepper-btn"
                onClick={() =>
                  onUpdateDiffOptions({
                    tabSize: Math.min(8, diffOptions.tabSize + 1),
                  })
                }
                aria-label={t('topbar.options.increaseTabSize')}
              >
                <Plus size={11} />
              </button>
            </div>
          </div>

          <div className="opt-row">
            <span>{t('topbar.options.showWhitespace')}</span>
            <button
              type="button"
              role="switch"
              aria-label={t('topbar.options.showWhitespace')}
              aria-checked={diffOptions.showWhitespace}
              className={`toggle-switch ${diffOptions.showWhitespace ? 'on' : ''}`}
              onClick={() => onUpdateDiffOptions({ showWhitespace: !diffOptions.showWhitespace })}
            />
          </div>

          <div className="opt-row">
            <span>{t('topbar.options.expandUnchanged')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={diffOptions.expandUnchanged}
              className={`toggle-switch ${diffOptions.expandUnchanged ? 'on' : ''}`}
              onClick={() =>
                onUpdateDiffOptions({
                  expandUnchanged: !diffOptions.expandUnchanged,
                })
              }
            />
          </div>

          <div className="popover-divider" />

          <div className="opt-row">
            <span>{t('topbar.options.theme')}</span>
            <div className="mini-segmented">
              <button
                type="button"
                className={`mini-seg-btn ${theme === 'dark' ? 'active' : ''}`}
                onClick={() => onSetTheme('dark')}
                data-testid="opt-theme-dark"
              >
                <Moon size={11} />
                {t('topbar.options.themeDark')}
              </button>
              <button
                type="button"
                className={`mini-seg-btn ${theme === 'light' ? 'active' : ''}`}
                onClick={() => onSetTheme('light')}
                data-testid="opt-theme-light"
              >
                <Sun size={11} />
                {t('topbar.options.themeLight')}
              </button>
            </div>
          </div>

          <div className="opt-row">
            <span>{t('topbar.options.language')}</span>
            <div className="mini-segmented">
              <button
                type="button"
                className={`mini-seg-btn ${activeLocale === 'en' ? 'active' : ''}`}
                onClick={() => setAppLocale('en')}
                data-testid="opt-lang-en"
              >
                English
              </button>
              <button
                type="button"
                className={`mini-seg-btn ${activeLocale === 'zh-CN' ? 'active' : ''}`}
                onClick={() => setAppLocale('zh-CN')}
                data-testid="opt-lang-zh"
              >
                简体中文
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
