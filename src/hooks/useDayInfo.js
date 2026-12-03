import { useState, useEffect } from 'react';
import { getHolidaysForYears } from '@/utils/holidayService';

const NAMA_HARI = ['Minggu','Senin','Selasa','Rabu','Kamis','Jumat','Sabtu'];
const NAMA_BULAN = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
const NAMA_BULAN_SHORT = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];

function formatTanggalIndo(date) {
  return `${date.getDate()} ${NAMA_BULAN[date.getMonth()]} ${date.getFullYear()}`;
}
function formatTanggalShort(date) {
  return `${date.getDate()} ${NAMA_BULAN_SHORT[date.getMonth()]}`;
}
function toKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

/**
 * Deteksi libur panjang: rangkaian hari libur (tanggal merah + weekend) ≥ 3 hari berturut-turut.
 * Termasuk "hari kejepit nasional" (harpitnas): hari kerja yang diapit hari libur di kedua sisi.
 *
 * Contoh harpitnas:
 *   - Minggu + [Senin kerja] + Selasa merah → Senin = harpitnas → 3 hari efektif
 *   - Kamis merah + [Jumat kerja] + Sabtu-Minggu → Jumat = harpitnas → 4 hari efektif
 *
 * holidayMap: { "YYYY-MM-DD": "Nama Libur" }
 * fromDate: Date object (hari ini)
 */
function detectLongHoliday(holidayMap, fromDate) {
  function isWeekend(d) {
    const dow = d.getDay();
    return dow === 0 || dow === 6;
  }
  function isHoliday(d) {
    return !!holidayMap[toKey(d)];
  }
  // Hari "off" = weekend ATAU tanggal merah ATAU harpitnas (diapit libur di kedua sisi)
  function isOffDay(d) {
    if (isWeekend(d) || isHoliday(d)) return true;
    const prev = new Date(d); prev.setDate(d.getDate() - 1);
    const next = new Date(d); next.setDate(d.getDate() + 1);
    return (isWeekend(prev) || isHoliday(prev)) && (isWeekend(next) || isHoliday(next));
  }
  function isHarpitnas(d) {
    if (isWeekend(d) || isHoliday(d)) return false;
    const prev = new Date(d); prev.setDate(d.getDate() - 1);
    const next = new Date(d); next.setDate(d.getDate() + 1);
    return (isWeekend(prev) || isHoliday(prev)) && (isWeekend(next) || isHoliday(next));
  }

  for (let startOffset = 0; startOffset <= 14; startOffset++) {
    const startD = new Date(fromDate);
    startD.setDate(fromDate.getDate() + startOffset);
    startD.setHours(0,0,0,0);
    if (!isOffDay(startD)) continue;

    let streakLen = 0;
    const streakD = new Date(startD);
    while (streakLen < 14) {
      if (!isOffDay(streakD)) break;
      streakLen++;
      streakD.setDate(streakD.getDate() + 1);
    }

    if (streakLen >= 3) {
      const endD = new Date(startD);
      endD.setDate(startD.getDate() + streakLen - 1);

      const holidayNames = [];
      const harpitnasDays = [];
      const scanD = new Date(startD);
      for (let i = 0; i < streakLen; i++) {
        const key = toKey(scanD);
        if (holidayMap[key]) holidayNames.push(holidayMap[key]);
        if (isHarpitnas(scanD)) harpitnasDays.push(scanD.getDate());
        scanD.setDate(scanD.getDate() + 1);
      }

      const uniqueNames = [...new Set(holidayNames)];
      let desc = uniqueNames.length > 0 ? uniqueNames.slice(0,2).join(' & ') : 'Weekend panjang';
      if (harpitnasDays.length > 0) desc += ` (harpitnas tgl ${harpitnasDays.join(',')})`;

      return {
        isLongHoliday: true,
        startDate: startD,
        endDate: endD,
        totalDays: streakLen,
        description: desc,
        startOffset,
        hasHarpitnas: harpitnasDays.length > 0,
        harpitnasDays,
        startLabel: formatTanggalShort(startD),
        endLabel: formatTanggalShort(endD),
      };
    }
  }
  return null;
}

/**
 * useDayInfo — fetch info hari ini, besok, dan deteksi libur panjang.
 *
 * Returns:
 *   todayInfo    : { isHoliday, holidayName, isWeekend, dayName, dateLabel }
 *   tomorrowInfo : { isHoliday, holidayName, isWeekend, dateLabel }
 *   longHoliday  : { isLongHoliday, startDate, endDate, totalDays, description, startOffset, startLabel, endLabel } | null
 *   loading      : boolean
 */
export function useDayInfo() {
  const [todayInfo, setTodayInfo] = useState(null);
  const [tomorrowInfo, setTomorrowInfo] = useState(null);
  const [longHoliday, setLongHoliday] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const today = new Date();
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);

    const dow = today.getDay();
    const isWeekend = dow === 0 || dow === 5 || dow === 6;
    const tomDow = tomorrow.getDay();
    const isTomWeekend = tomDow === 0 || tomDow === 5 || tomDow === 6;

    const todayY = today.getFullYear();
    const nextMonth = new Date(today);
    nextMonth.setMonth(today.getMonth() + 1);
    const nextMonthY = nextMonth.getFullYear();

    const todayDateStr = toKey(today);
    const tomDateStr = toKey(tomorrow);

    getHolidaysForYears([todayY, tomorrow.getFullYear(), nextMonthY])
      .then((holidayMap) => {
        if (!active) return;

        const todayHolidayName = holidayMap[todayDateStr] || null;
        setTodayInfo({
          isHoliday: Boolean(todayHolidayName),
          holidayName: todayHolidayName,
          isWeekend,
          dayName: NAMA_HARI[dow],
          dateLabel: formatTanggalIndo(today),
        });

        const tomHolidayName = holidayMap[tomDateStr] || null;
        setTomorrowInfo({
          isHoliday: Boolean(tomHolidayName),
          holidayName: tomHolidayName,
          isWeekend: isTomWeekend,
          dateLabel: formatTanggalIndo(tomorrow),
        });

        const lh = detectLongHoliday(holidayMap, today);
        setLongHoliday(lh);
      })
      .catch(() => {
        if (!active) return;
        setTodayInfo({
          isHoliday: false,
          holidayName: null,
          isWeekend,
          dayName: NAMA_HARI[dow],
          dateLabel: formatTanggalIndo(today),
        });
        setTomorrowInfo({
          isHoliday: false,
          holidayName: null,
          isWeekend: isTomWeekend,
          dateLabel: formatTanggalIndo(tomorrow),
        });
        setLongHoliday(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  return { todayInfo, tomorrowInfo, longHoliday, loading };
}

export default useDayInfo;
