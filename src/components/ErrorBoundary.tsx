import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('Sora ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      let displayMessage = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed?.error) {
          displayMessage = `Data sync error (${parsed.operationType || 'read'}): ${parsed.error}`;
        }
      } catch {
        // plain message
      }

      if (/dynamically imported module|loading chunk|failed to fetch/i.test(displayMessage)) {
        displayMessage = 'A newer version is ready. Reload to continue.';
      }

      return (
        <div className="min-h-screen bg-transparent text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-md w-full p-4 text-center space-y-4">
            <h1 className="font-display text-2xl font-semibold text-white">Something went wrong</h1>
            <p className="text-sm text-slate-400 leading-relaxed">{displayMessage}</p>
            <div className="flex items-center justify-center gap-5">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center justify-center px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 border-0 text-sm font-semibold text-white transition-colors cursor-pointer"
              >
                Reload
              </button>
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, message: '' });
                  window.location.assign('/');
                }}
                className="inline-flex items-center justify-center p-0 bg-transparent border-0 text-sm font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
              >
                Home
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
