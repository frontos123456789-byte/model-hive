import { Component, type ErrorInfo, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('UI crashed', error, info);
  }

  override render() {
    if (this.state.error) {
      return (
        <div className="fatal-error">
          <p className="eyebrow">Ошибка интерфейса</p>
          <h1>Интерфейс споткнулся.</h1>
          <p>{this.state.error.message}</p>
          <button className="btn btn--accent" onClick={() => window.location.reload()}>
            Перезагрузить
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
