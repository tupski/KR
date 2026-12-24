// Helper log aktivitas: otomatis menempelkan identitas perangkat.
//
// Jalur utama (setelah migration SQL dijalankan): RPC log_activity versi
// baru menerima p_device_id/p_device_name/p_device_info dan server
// mengisi ip_address dari header request.
// Fallback (SQL belum dijalankan): RPC lama 3 parameter, info perangkat
// dititipkan di metadata.device. Jadi merge kode boleh duluan, SQL
// menyusul, tanpa deploy ulang dan tanpa error ke user.
// Logging tidak boleh menggagalkan aksi utama: semua error ditelan
// (hanya console.warn), pemanggil menerima { error } untuk pola toast lama.
import { supabase } from '@/lib/customSupabaseClient';
import { getDeviceIdentity } from '@/lib/deviceIdentity';

// Setelah RPC baru terbukti ada / terbukti belum ada, ingat hasilnya agar
// tidak mencoba jalur yang salah di setiap log. null = belum tahu.
let deviceRpcAvailable = null;

const isMissingFunctionError = (error) => {
  if (!error) return false;
  const msg = `${error.code || ''} ${error.message || ''}`.toLowerCase();
  return (
    error.code === 'PGRST202' || // fungsi tidak ditemukan di schema cache
    error.code === '42883' || // undefined_function
    msg.includes('could not find the function') ||
    msg.includes('does not exist')
  );
};

export const logActivity = async (action, details = null, metadata = {}) => {
  try {
    const identity = await getDeviceIdentity();

    if (deviceRpcAvailable !== false) {
      const { error } = await supabase.rpc('log_activity', {
        p_action: action,
        p_details: details,
        p_metadata: metadata || {},
        p_device_id: identity.device_id,
        p_device_name: identity.device_name,
        p_device_info: identity.device_info,
      });
      if (!error) {
        deviceRpcAvailable = true;
        return { error: null };
      }
      if (!isMissingFunctionError(error)) {
        console.warn('[activityLog] gagal mencatat log:', error.message);
        return { error };
      }
      // SQL belum dijalankan — jatuh ke fallback di bawah.
      deviceRpcAvailable = false;
    }

    const { error } = await supabase.rpc('log_activity', {
      p_action: action,
      p_details: details,
      p_metadata: {
        ...(metadata || {}),
        device: {
          device_id: identity.device_id,
          device_name: identity.device_name,
          ...identity.device_info,
        },
      },
    });
    if (error) console.warn('[activityLog] gagal mencatat log (fallback):', error.message);
    return { error: error || null };
  } catch (err) {
    console.warn('[activityLog] gagal mencatat log:', err?.message || err);
    return { error: err };
  }
};

// Fire-and-forget untuk titik log tambahan: tidak di-await pemanggil,
// tidak pernah melempar.
export const logActivityAsync = (action, details = null, metadata = {}) => {
  logActivity(action, details, metadata).catch(() => {});
};

// Untuk tes: reset cache ketersediaan RPC.
export const __resetActivityLogForTests = () => { deviceRpcAvailable = null; };
