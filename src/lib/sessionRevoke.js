/**
 * Helper logout sesi (revoke) — dipakai UserManagementModern,
 * AccountSettings, dan SupabaseAuthContext.
 *
 * Fakta Supabase Auth: menghapus auth.sessions mencabut refresh token,
 * tetapi access token JWT yang sudah terbit tetap valid sampai expiry.
 * Karena itu aplikasi mengecek is_current_session_active() berkala dan
 * logout lokal begitu sesinya ternyata sudah dicabut server.
 */

/** Tampilkan pilihan logout hanya bila edit user + password diganti + simpan sukses. */
export function shouldPromptLogoutAfterPasswordSave({ isEdit, passwordChanged, saveSucceeded }) {
  return Boolean(isEdit && passwordChanged && saveSucceeded);
}

/** Super admin ganti password sendiri -> semua sesi akun itu wajib logout. */
export function shouldLogoutAllAfterOwnPasswordChange(userRole) {
  return userRole === 'super_admin';
}

export async function revokeUserSessions(supabase, userId) {
  const { error } = await supabase.rpc('admin_sign_out_user', {
    p_target_user_id: userId,
  });
  if (error) throw error;
  return true;
}

export async function setUserPasswordAsAdmin(supabase, userId, password) {
  const { error } = await supabase.rpc('admin_set_user_password', {
    p_target_user_id: userId,
    p_password: password,
  });
  if (error) throw error;
  return true;
}

/**
 * true bila sesi ini masih ada di server.
 * Error (mis. migrasi belum dijalankan) -> anggap aktif, jangan logout palsu.
 */
export async function checkCurrentSessionActive(supabase) {
  try {
    const { data, error } = await supabase.rpc('is_current_session_active');
    if (error) return true;
    return data !== false;
  } catch {
    return true;
  }
}
