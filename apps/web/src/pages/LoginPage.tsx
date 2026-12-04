import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { Brand } from '../components/Brand';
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

const PROVIDERS = ['OpenRouter', 'Groq', 'Cerebras', 'Google AI Studio'] as const;

type PreviewMode = 'chat' | 'code';

export function LoginPage() {
  const { user, authConfig, authConfigError, retryAuthConfig, loading, loginDev, toast } = useApp();
  const [params, setParams] = useSearchParams();
  const [preview, setPreview] = useState<PreviewMode>('chat');
  const oauthError = params.get('error');

  if (user) return <Navigate to="/chat" replace />;

  const hideOauthError = () => {
    const next = new URLSearchParams(params);
    next.delete('error');
    setParams(next, { replace: true });
  };

  return (
    <div className="login-page">
      <header className="login-top">
        <Brand to="/login" />
        <span>Бесплатные модели в одном чате</span>
      </header>

      <div className="login-main">
        <section className="login-copy">
          <h1>Один чат для бесплатных моделей.</h1>
          <p>
            ModelHive сам выбирает модель под задачу и продолжает ответ, если у неё кончился лимит.
            В режиме кода несколько моделей собирают одну страницу.
          </p>

          <div className="login-providers">
            <p>Провайдеры</p>
            <ul>
              {PROVIDERS.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </div>

          <div className="landing-preview">
            <div className="landing-preview-switch" role="group" aria-label="Пример интерфейса">
              <button type="button" aria-pressed={preview === 'chat'} onClick={() => setPreview('chat')}>
                Умный чат
              </button>
              <button type="button" aria-pressed={preview === 'code'} onClick={() => setPreview('code')}>
                Code Mode
              </button>
            </div>
            {preview === 'chat' ? <ChatPreview /> : <CodePreview />}
          </div>
        </section>

        <section className="login-panel">
          <h2>Вход</h2>
          <p>Через Google. Пароль не нужен.</p>

          {oauthError && (
            <div className="login-error" role="alert">
              <p>{ERRORS[oauthError] ?? 'Ошибка входа'}</p>
              <button type="button" className="btn btn--ghost btn--small" onClick={hideOauthError}>
                Скрыть
              </button>
            </div>
          )}

          {loading ? (
            <div className="login-loading-box" role="status">
              <span className="spinner" />
              <span>Проверяем доступ к серверу…</span>
            </div>
          ) : authConfigError ? (
            <div className="login-error" role="alert">
              <strong>Не удалось проверить вход</strong>
              <p>{authConfigError}</p>
              <button type="button" className="btn btn--ghost btn--small" onClick={() => void retryAuthConfig()}>
                Повторить
              </button>
            </div>
          ) : authConfig?.googleConfigured ? (
            <>
              <a className="google-button" href="/api/auth/google">
                <GoogleIcon />
                <span>Войти через Google</span>
              </a>
              <p className="login-access-note">
                Доступ закрыт. Вход работает только для адресов из списка ALLOWED_EMAILS.
              </p>
            </>
          ) : (
            <div className="login-warning">
              <strong>Google ещё не подключён</strong>
              <span>Для локальной проверки можно войти без Google.</span>
            </div>
          )}

          {authConfig?.devAuth && !loading && !authConfigError && (
            <>
              <div className="login-divider"><span>или локально</span></div>
              <button
                className="btn btn--ghost"
                onClick={() => {
                  void loginDev().catch((error: Error) => toast(error.message, 'error'));
                }}
              >
                Войти для проверки
              </button>
            </>
          )}
        </section>
      </div>

      <footer className="login-footer">
        <span>ModelHive</span>
        <span>Ключи провайдеров остаются на сервере</span>
      </footer>
    </div>
  );
}

function ChatPreview() {
  return (
    <div className="landing-preview-frame">
      <aside className="landing-preview-side">
        <span className="is-active">Debounce на TypeScript</span>
        <span>Перевод README</span>
        <span>Короткий SQL</span>
      </aside>
      <div className="landing-preview-main">
        <div className="landing-preview-thread">
          <p className="landing-preview-user">Напиши debounce с типами и отменой.</p>
          <div className="landing-preview-assistant">
            <p>
              Обёртка сбрасывает таймер на каждом вызове. <code>cancel()</code> останавливает отложенный запуск и не трогает последний результат.
            </p>
            <span className="landing-preview-model"><i />Llama 3.3 70B · Groq</span>
          </div>
        </div>
        <div className="landing-preview-composer">
          <span>Сообщение</span>
          <i className="landing-preview-send" />
        </div>
      </div>
    </div>
  );
}

function CodePreview() {
  return (
    <div className="landing-preview-frame landing-preview-frame--code">
      <div className="landing-preview-tabs">
        <span className="is-active">index.html</span>
        <span>styles.css</span>
        <span>main.js</span>
        <em>3 модели</em>
      </div>
      <div className="landing-preview-split">
        <pre className="landing-preview-code">
          <span className="tok-key">function</span>
          {' Hero() {\n  return (\n    <section className="hero">\n      <h1>Frequency Lab</h1>\n      <Waveform />\n    </section>\n  );\n}'}
        </pre>
        <div className="landing-preview-stage">
          <strong>Frequency Lab</strong>
          <span>Студия звукозаписи</span>
          <div className="landing-preview-bars" aria-hidden="true">
            <i /><i /><i /><i /><i />
          </div>
        </div>
      </div>
      <div className="landing-preview-rooms">
        <span>Llama · вёрстка</span>
        <span className="is-active">Gemini · сцена</span>
        <span>Qwen · ревью</span>
      </div>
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
