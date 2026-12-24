/**
 * Menghitung waktu checkout maksimal (12:00 WIB) untuk sewa harian.
 * Aturan: 
 * - Jika check-in sebelum jam 12:00, dianggap menginap untuk malam sebelumnya (checkout hari yang sama jam 12:00 untuk 1 malam).
 * - Jika check-in setelah jam 12:00, checkout adalah keesokan harinya jam 12:00 untuk 1 malam.
 */
export const computeNoonCheckout = (checkInDate, nights = 1) => {
  const safeNights = Math.max(Number(nights) || 1, 1);
  const isBeforeNoon = checkInDate.getHours() < 12;
  const addDays = isBeforeNoon ? Math.max(safeNights - 1, 0) : safeNights;
  
  const checkoutDate = new Date(checkInDate);
  checkoutDate.setDate(checkoutDate.getDate() + addDays);
  checkoutDate.setHours(12, 0, 0, 0);
  return checkoutDate;
};

/**
 * Menghitung waktu berakhirnya sewa.
 */
export const calcEndAt = (tx) => {
  if (tx.checkout_at) return new Date(tx.checkout_at);
  const start = new Date(tx.checkin_at || tx.created_at);
  const hours = Number(tx.rental_duration || 1);
  return new Date(start.getTime() + hours * 3600000);
};

/**
 * Menentukan apakah sebuah kamar sedang terisi berdasarkan daftar transaksi.
 * Berbeda dengan logika lama, fungsi ini mengecek seluruh transaksi yang mungkin tumpang tindih.
 */
export const getActiveTransaction = (roomLokasi, roomName, transactions, now = new Date()) => {
  if (!transactions || !Array.isArray(transactions)) return null;
  
  // Cari transaksi yang:
  // 1. Lokasi dan nomor kamar cocok
  // 2. Waktu 'sekarang' berada di antara check-in dan (estimasi) checkout
  return transactions.find(tx => {
    if (tx.apartment_location !== roomLokasi || tx.room_number !== roomName) return false;
    
    const start = new Date(tx.checkin_at || tx.created_at);
    const end = calcEndAt(tx);
    
    return now >= start && now < end;
  });
};

/**
 * Format waktu ke WIB (Indonesian Style)
 */
export const formatTimeWIB = (date) => {
  if (!date) return '-';
  const d = new Date(date);
  if (isNaN(d.getTime())) return '-';
  
  const parts = new Intl.DateTimeFormat('id-ID', {
    weekday: 'long',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  
  const getPart = (type) => parts.find((part) => part.type === type)?.value || '';
  return `${getPart('weekday')}, ${getPart('day')} ${getPart('month')} ${getPart('year')}, ${getPart('hour')}:${getPart('minute')} WIB`;
};

export const capitalizeWords = (str) => {
  if (!str) return '-';
  return str.toLowerCase().split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
};

export const getRentalConfig = (rentalType, duration, customHours, checkInDate = new Date()) => {
  if (rentalType === 'PER_MALAM') {
    const nights = duration === 'Custom' ? Math.max(Number(customHours) || 1, 1) : 1;
    const checkoutDate = computeNoonCheckout(checkInDate, nights);
    const durationMs = checkoutDate.getTime() - checkInDate.getTime();
    const rentalHours = Math.max(Math.ceil(durationMs / 3600000), 1);
    return { rentalHours, checkoutDate };
  }
  
  const hours = duration === 'Custom' 
    ? Math.max(Number(customHours) || 1, 1) 
    : Number(String(duration).match(/\d+/)?.[0] || 1);
  const checkoutDate = new Date(checkInDate.getTime() + hours * 3600000);
  return { rentalHours: hours, checkoutDate };
};

/**
 * Mode input mundur (backdate): check-in yang jamnya sudah lewat cukup jauh
 * dari sekarang, dipakai untuk menginput data lama yang ketinggalan.
 * Grace 30 menit wajib ada karena nilai awal field check-in adalah jam
 * sekarang yang dibulatkan ke menit — tanpa grace, mode mundur akan aktif
 * sendiri sesaat setelah form dibuka dan kamar terisi jadi bisa dipilih
 * untuk input normal. Data ketinggalan yang kamarnya sekarang sudah dipakai
 * tamu lain praktis selalu check-in jauh lebih lama dari 30 menit lalu.
 */
export const BACKDATE_GRACE_MS = 30 * 60 * 1000;

export const isBackdatedCheckIn = (checkInDate, now = new Date()) => {
  const start = checkInDate instanceof Date ? checkInDate : new Date(checkInDate);
  if (Number.isNaN(start.getTime())) return false;
  return start.getTime() < now.getTime() - BACKDATE_GRACE_MS;
};

/**
 * Opsi lokasi apartemen untuk form transaksi. Normalnya lokasi yang semua
 * kamarnya terisi sekarang ditandai "(Habis)" dan tidak bisa dipilih.
 * Di mode input mundur lokasi itu tetap bisa dipilih (label "(Penuh
 * sekarang)") karena tamu lama check-in saat kamar masih kosong.
 */
export const buildLokasiOptions = (lokasiList, kamarList, occupiedMap, backdated = false) =>
  (lokasiList || []).map((x) => {
    const roomsInLocation = (kamarList || []).filter((room) => room.lokasi === x.name);
    const availableCount = roomsInLocation.filter(
      (room) => !(occupiedMap || {})[`${room.lokasi}__${room.name}`]
    ).length;
    const soldOut = roomsInLocation.length > 0 && availableCount === 0;
    if (!soldOut) return { value: x.name, label: x.name, isDisabled: false };
    return backdated
      ? { value: x.name, label: `${x.name} (Penuh sekarang)`, isDisabled: false }
      : { value: x.name, label: `${x.name} (Habis)`, isDisabled: true };
  });

/**
 * Opsi nomor kamar untuk form transaksi. Normalnya kamar yang terisi
 * sekarang tidak bisa dipilih; di mode input mundur semua kamar di lokasi
 * terpilih bisa dipilih, yang terisi sekarang tetap diberi label penanda.
 */
export const buildKamarOptions = (kamarList, lokasi, occupiedMap, backdated = false) =>
  (kamarList || [])
    .filter((x) => x.lokasi === lokasi)
    .map((x) => {
      const occupied = Boolean((occupiedMap || {})[`${x.lokasi}__${x.name}`]);
      if (!occupied) return { value: x.name, label: x.name, isDisabled: false };
      return backdated
        ? { value: x.name, label: `${x.name} (Terisi sekarang)`, isDisabled: false }
        : { value: x.name, label: `${x.name} (Terisi)`, isDisabled: true };
    });

/**
 * Cari transaksi tercatat yang rentang waktunya tumpang tindih dengan
 * rentang baru [start, end). Dipakai anti-double-booking di form transaksi,
 * termasuk mode input mundur: data lama yang sah tidak bentrok dengan
 * transaksi mana pun, sedangkan overlap nyata (mis. data yang sama sudah
 * pernah terinput) tetap tertolak. Checkout lama == check-in baru tidak
 * bentrok, dan baris lama tanpa checkout_at dihitung dari
 * check-in + rental_duration (calcEndAt).
 */
export const findOverlappingTransaction = (transactions, start, end) =>
  (transactions || []).find((tx) => {
    const existingStart = new Date(tx.checkin_at || tx.created_at);
    const existingEnd = calcEndAt(tx);
    return start < existingEnd && end > existingStart;
  }) || null;
