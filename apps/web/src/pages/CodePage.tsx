import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowRight,
  Boxes,
  Braces,
  Check,
  ChevronRight,
  Code2,
  GitBranch,
  Layers,
  LockKeyhole,
  Plus,
  ScanSearch,
  Sparkles,
  Trophy,
  Wand2,
} from 'lucide-react';
import { api, formatDate, post } from '../lib/api';
import type { CodeProject, ModelsResponse, ProjectSummary } from '../types';
import { useApp } from '../state/AppContext';
import { useProjectLive } from '../hooks/useProjectLive';
import { CodeWorkspace, statusLabel } from '../components/code/CodeWorkspace';

const EXAMPLES = [
  {
    label: 'canvas-игра',
    prompt:
      'Сделай игру на canvas: космический корабль уклоняется от астероидов, есть счёт, ускорение и экран проигрыша. Управление стрелками и касанием.',
  },
  {
    label: 'лендинг',
    prompt:
      'Сделай тёмный лендинг для вымышленной студии звукозаписи Frequency Lab: hero, waveform-анимация на canvas, релизы, тарифы и адаптив.',
  },
  {
    label: 'дашборд',
    prompt:
      'Сделай интерактивный дашборд аналитики с тремя графиками на SVG/canvas, фильтром периода и живыми случайными данными без внешних библиотек.',
  },
  {
    label: 'node api',
    prompt:
      'Сделай небольшой Node-сервер без зависимостей: in-memory API заметок и HTML-клиент. Сервер должен слушать process.env.PORT.',
  },
];

export function CodePage() {
  const { id } = useParams();
  if (id) return <CodeWorkspace projectId={id} />;
  return <CodeLanding />;
}

function CodeLanding() {
  const navigate = useNavigate();
  const { toast, authConfig } = useApp();
  const [brief, setBrief] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modelsData, setModelsData] = useState<ModelsResponse | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);

  useEffect(() => {
    api<ModelsResponse>('/api/models')
      .then(setModelsData)
      .catch((error: unknown) => toast(error instanceof Error ? error.message : 'Не удалось загрузить модели', 'error'));
    api<{ projects: ProjectSummary[] }>('/api/code/projects')
      .then((result) => setProjects(result.projects))
      .catch(() => undefined)
      .finally(() => setLoadingProjects(false));
  }, []);

  const availableModels = modelsData?.models.filter((model) => model.providerConfigured) ?? [];
  const busyModelLabels = projects
    .filter((project) => ['planning', 'generating', 'repairing'].includes(project.status))
    .flatMap((project) => project.models)
    .slice(0, 3);

  const start = async () => {
    if (brief.trim().length < 4 || creating) return;
    setCreating(true);
    setError(null);
    try {
      const result = await post<{ project: CodeProject }>('/api/code/projects', { brief: brief.trim() });
      navigate(`/code/${result.project.id}`);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Не удалось запустить режиссёра');
      setCreating(false);
    }
  };

  return (
    <div className="code-landing">
      <header className="landing-top">
        <div className="topbar-title">
          <span className="page-kicker"><Code2 size={12} /> Режим кода</span>
          <h1>Комната режиссёра</h1>
        </div>
        <div className="landing-top-meta">
          <span className="pool-pill"><span className={`pool-dot ${availableModels.length ? 'pool-dot--live' : ''}`} />{availableModels.length} моделей</span>
          <Link to="/settings" className="btn btn--ghost btn--small">Настроить пул <ChevronRight size={13} /></Link>
        </div>
      </header>

      <div className="landing-scroll">
        <section className="landing-hero">
          <div className="landing-copy">
            <span className="eyebrow"><Sparkles size={13} /> Команда моделей</span>
            <h2>
              Опишите идею.
              <br />
              <span>Команда моделей соберёт её вместе.</span>
            </h2>
            <p>
              Агенты встречаются в песочнице и сами делят роли: текст, дизайн, функционал и помощь.
              Потом все вместе собирают одну страницу у вас на глазах, с настоящими фото.
            </p>
            <div className="landing-trust">
              <span><GitBranch size={14} /> один сайт · у каждого своя роль</span>
              <span><ScanSearch size={14} /> валидация + ревью</span>
              <span><LockKeyhole size={14} /> код только в sandbox</span>
            </div>
          </div>

          <div className="director-diagram" aria-hidden="true">
            <div className="diagram-orbit">
              <div className="diagram-core"><Wand2 size={19} /><span>Режиссёр</span></div>
              {availableModels.slice(0, 3).map((model, index) => (
                <div key={model.id} className={`diagram-model diagram-model--${index}`}>
                  <i style={{ background: model.color }} />
                  {model.label}
                </div>
              ))}
              {availableModels.length === 0 && (
                <div className="diagram-model diagram-model--1"><i /> демо-команда</div>
              )}
              <span className="diagram-ring diagram-ring--1" />
              <span className="diagram-ring diagram-ring--2" />
            </div>
            <div className="diagram-result">
              <span><Trophy size={13} /> лучшая ветка</span>
              <span><Check size={13} /> проверено</span>
            </div>
          </div>
        </section>

        <section className={`code-new-card ${creating ? 'code-new-card--busy' : ''}`}>
          <div className="code-new-head">
            <div>
              <span className="eyebrow">Новая сборка</span>
              <h3>Что построим?</h3>
            </div>
            <span className="code-new-count">{availableModels.length >= 2 ? 'до 4 агентов · одна страница' : 'нужно ≥ 2 моделей'}</span>
          </div>
          <textarea
            value={brief}
            onChange={(event) => setBrief(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void start();
            }}
            placeholder="Опишите сайт, игру, скрипт, canvas-анимацию или API. Чем конкретнее результат, тем лучше ветки."
            rows={4}
            disabled={creating}
          />
          <div className="code-new-bottom">
            <div className="example-chips">
              {EXAMPLES.map((example) => (
                <button key={example.label} onClick={() => setBrief(example.prompt)} disabled={creating}>
                  {example.label}
                </button>
              ))}
            </div>
            <button
              className="btn btn--accent build-button"
              onClick={() => void start()}
              disabled={brief.trim().length < 4 || creating || availableModels.length < 2}
            >
              {creating ? <span className="mini-spinner" /> : <Wand2 size={15} />}
              {creating ? 'Режиссёр собирает команду' : 'Запустить команду'}
              {!creating && <ArrowRight size={15} />}
            </button>
          </div>
          {creating && (
            <div className="director-thinking">
              <span className="wave" />
              <span>классификация задачи → выбор 2–3 моделей → изоляция веток</span>
              <small>займёт меньше 15 секунд до старта</small>
            </div>
          )}
          {error && <p className="form-error">{error}</p>}
          {availableModels.length < 2 && (
            <p className="form-warning">
              Для арены нужны минимум две доступные модели. Включите <code>MOCK_PROVIDER=true</code> или добавьте ключ
              в <Link to="/settings">настройках</Link>.
            </p>
          )}
          {busyModelLabels.length > 0 && (
            <p className="landing-busy"><span className="mini-spinner" /> Сейчас в работе: {busyModelLabels.slice(0, 3).join(' · ')}</p>
          )}
        </section>

        <section className="landing-columns">
          <div className="landing-section-head">
            <div>
              <span className="eyebrow">Недавние</span>
              <h3>Ваши арены</h3>
            </div>
            <span>{projects.length} проектов</span>
          </div>

          {loadingProjects ? (
            <div className="project-grid">
              {[0, 1, 2].map((item) => <span key={item} className="skeleton project-skeleton" />)}
            </div>
          ) : projects.length === 0 ? (
            <div className="projects-empty">
              <Boxes size={24} />
              <p>Пока пусто. Первый запуск появится здесь со всеми ветками и результатом.</p>
            </div>
          ) : (
            <div className="project-grid">
              {projects.slice(0, 6).map((project) => (
                <Link to={`/code/${project.id}`} key={project.id} className="project-card">
                  <div className="project-card-top">
                    <span className={`project-status project-status--${project.status}`}>{statusLabel(project.status)}</span>
                    <span>{formatDate(project.updatedAt)}</span>
                  </div>
                  <h4>{project.title}</h4>
                  <p>{project.brief}</p>
                  <div className="project-card-models">
                    {project.models.slice(0, 3).map((model) => <span key={model}>{model}</span>)}
                  </div>
                  <div className="project-card-bottom">
                    <span>{project.totalOutputTokens.toLocaleString('ru-RU')} ток.</span>
                    <span className="project-open">Открыть <ArrowRight size={13} /></span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="landing-pipeline">
          <div className="pipeline-step">
            <span className="pipeline-num">01</span>
            <Braces size={18} />
            <div><strong>Классификация</strong><p>Код, разговор, рассуждение или длинный контекст — за миллисекунды.</p></div>
          </div>
          <div className="pipeline-step">
            <span className="pipeline-num">02</span>
            <Layers size={18} />
            <div><strong>Параллельные ветки</strong><p>Каждая модель в своей папке. Никаких конфликтов правок.</p></div>
          </div>
          <div className="pipeline-step">
            <span className="pipeline-num">03</span>
            <ScanSearch size={18} />
            <div><strong>Проверка и ревью</strong><p>Синтаксис, ассеты, runtime в sandbox и независимый reviewer.</p></div>
          </div>
          <div className="pipeline-step">
            <span className="pipeline-num">04</span>
            <Trophy size={18} />
            <div><strong>Сравнение, не склейка</strong><p>Побеждает лучшая цельная версия. Остальные остаются для сравнения.</p></div>
          </div>
        </section>

        {authConfig?.mockProvider && (
          <p className="landing-demo-note">
            <Plus size={12} /> MOCK_PROVIDER включён: ветки создаёт локальный demo-движок. Отключите его в .env, чтобы арена
            работала на реальных бесплатных моделях.
          </p>
        )}
      </div>
    </div>
  );
}

export { useProjectLive };
