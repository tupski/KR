import React from 'react';

// Error boundary per tab: satu tab yang crash saat render tidak lagi
// membuat seluruh aplikasi layar putih. Dipasang dengan key={activeTab}
// di App.jsx, jadi pindah tab otomatis mereset state error ini.
export default class TabErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    console.error('[TabErrorBoundary]', error, info);
  }

  handleRetry = () => {
    this.setState({ hasError: false });
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <div className="mx-auto flex min-h-[40vh] w-full max-w-md flex-col items-center justify-center gap-3 px-4 py-10 text-center">
        <p className="text-base font-semibold text-slate-800">Halaman ini gagal dimuat</p>
        <p className="text-sm text-slate-500">
          Terjadi kesalahan saat menampilkan halaman ini. Data Anda aman — coba lagi, atau muat ulang halaman.
        </p>
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={this.handleRetry}
            className="rounded-xl bg-cyan-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-cyan-700"
          >
            Coba lagi
          </button>
          <button
            type="button"
            onClick={this.handleReload}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            Muat ulang halaman ini
          </button>
        </div>
      </div>
    );
  }
}
