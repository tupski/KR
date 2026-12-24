import React, { useEffect, useState } from 'react';

// Jam header yang terisolasi: state + interval tinggal di komponen kecil
// ini, jadi tick jam tidak lagi me-render ulang seluruh App.
// Format tampilan sama persis seperti sebelumnya (tanggal panjang id-ID
// + jam:menit WIB). Karena yang ditampilkan hanya jam:menit, interval
// 20 detik cukup — menit berganti paling lambat 20 detik setelahnya.
export default function LiveClock({ className }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 20000);
    return () => clearInterval(timer);
  }, []);

  const opts = { timeZone: 'Asia/Jakarta', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
  const dateStr = now.toLocaleDateString('id-ID', opts);
  const timeStr = now.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false });

  return <span className={className}>{`${dateStr} — ${timeStr} WIB`}</span>;
}
