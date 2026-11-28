import { useEffect } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Code2, LockKeyhole, Sparkles } from 'lucide-react';
import { Brand, BrandMark } from '../components/Brand';
import { Splash } from '../components/Splash';
import { useApp } from '../state/AppContext';

const ERRORS: Record<string, string> = {
  google_not_configured: 'Google OAuth ещё не настроен на сервере. Добавьте GOOGLE_CLIENT_ID и GOOGLE_CLIENT_SECRET в .env.',
  oauth_state: 'Сессия входа истекла. Попробуйте снова.',
  oauth_exchange: 'Google отклонил обмен кода. Проверьте redirect URI и client secret.',
  oauth_token: 'Google не вернул access token.',
  oauth_profile: 'Не удалось получить профиль Google.',
  oauth_email: 'В профиле Google нет email.',
  oauth_failed: 'Не удалось завершить вход через Google.',
  oauth_bad_request: 'Некорректный ответ OAuth.',
  email_not_allowed: 'Этот Google-аккаунт не в списке разрешённых (ALLOWED_EMAILS). Попросите владельца добавить ваш email.',
  email_unverified: 'Email этого Google-аккаунта не подтверждён.',
  allowlist_empty: 'Вход через Google закрыт: на сервере не задан ALLOWED_EMAILS.',
};

export function LoginPage() {
  const { user, authConfig, loading, loginDev, toast } = useApp();
  const [params] = useSearchParams();
  const oauthError = params.get('error');

  useEffect(() => {
    if (oauthError) toast(ERRORS[oauthError] ?? 'Ошибка входа', 'error');
  }, [oauthError, toast]);

  if (loading) return <Splash label="Проверяем вход" />;
  if (user) return <Navigate to="/chat" replace />;

  return (
    <div className="login-page">
      <div className="login-grid" aria-hidden="true" />
      <div className="login-glow" aria-hidden="true" />

      <header className="login-top">
        <Brand />
        <span className="login-top-note">бесплатные модели · один чат</span>
      </header>

      <div className="login-main">
        <section className="login-copy">
          <span className="eyebrow"><Sparkles size={13} /> Один улей · много моделей</span>
          <h1 className="display">
            Один запрос.
            <br />
            <em>Нужный ответ.</em>
          </h1>
          <p>
            ModelHive сам выбирает бесплатную модель под задачу и переключает её, если лимит кончился.
            В режиме кода команда моделей собирает сайт у вас на глазах.
          </p>

          <div className="login-features">
            <span><Code2 size={15} /> до 4 агентов на одном холсте</span>
            <span><LockKeyhole size={15} /> ключи только на сервере</span>
            <span><span className="tiny-dot" /> запасная модель без обрыва</span>
          </div>

          <div className="login-orbit" aria-hidden="true">
            <div className="login-orbit-core"><BrandMark size={46} /></div>
            <div className="orbit-card orbit-card--a">
              <span className="orbit-dot" style={{ background: 'var(--accent)' }} />
              <b>Ателье</b>
              <small>пишет стили</small>
            </div>
            <div className="orbit-card orbit-card--b">
              <span className="orbit-dot" style={{ background: 'var(--cyan)' }} />
              <b>Спринтер</b>
              <small>проверяет холст</small>
            </div>
            <div className="orbit-card orbit-card--c">
              <span className="orbit-dot" style={{ background: 'var(--violet)' }} />
              <b>Критик</b>
              <small>нашёл 2 бага</small>
            </div>
            <span className="orbit-line orbit-line--a" />
            <span className="orbit-line orbit-line--b" />
            <span className="orbit-line orbit-line--c" />
          </div>
        </section>

        <section className="login-panel">
          <div className="login-panel-head">
            <span className="login-panel-kicker">Вход</span>
            <h2 className="display">В улей</h2>
            <p>Только Google. Без паролей и SMS.</p>
          </div>

          {authConfig?.googleConfigured ? (
            <a className="google-button" href="/api/auth/google">
              <GoogleIcon />
              <span>Войти через Google</span>
              <ArrowRight size={16} />
            </a>
          ) : (
            <div className="login-warning">
              <strong>Google OAuth не настроен</strong>
              <span>Добавьте ключи в <code>.env</code> и перезапустите сервер. Для локальной проверки доступен dev-вход.</span>
            </div>
          )}

          {authConfig?.devAuth && (
            <>
              <div className="login-divider"><span>или локально</span></div>
              <button
                className="btn btn--ghost btn--full"
                onClick={() => {
                  void loginDev().catch((error: Error) => toast(error.message, 'error'));
                }}
              >
                Войти как Dev Pilot
                <span className="key-hint">локально</span>
              </button>
            </>
          )}

          <div className="login-panel-foot">
            <LockKeyhole size={13} />
            <span>API-ключи никогда не покидают сервер</span>
          </div>
        </section>
      </div>

      <footer className="login-footer">
        <span>ModelHive · версия 0.1</span>
        <span>OpenRouter · Groq · Cerebras · Google AI Studio</span>
      </footer>
    </div>
  );
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z" />
      <path fill="#FBBC05" d="M3.97 10.72a5.41 5.41 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z" />
    </svg>
  );
}
