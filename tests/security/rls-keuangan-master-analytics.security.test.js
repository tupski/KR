import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

// Static verification (audit 2026-12-29 T1/T2/T3): membuktikan migration
// memuat kontrol yang benar. Verifikasi efektif di DB live tetap manual
// (lihat supabase/manual/rls-keuangan-master-analytics.md).

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(
  resolve(here, '../../supabase/migrations/20261229020000_rls_keuangan_master_analytics.sql'),
  'utf8',
);
const docs = readFileSync(
  resolve(here, '../../supabase/manual/rls-keuangan-master-analytics.md'),
  'utf8',
);

describe('T1 — SELECT keuangan dipersempit', () => {
  it('meng-drop policy SELECT longgar persis namanya di 5 tabel keuangan', () => {
    for (const table of [
      'pengeluaran', 'requests', 'tagihan_bulanan',
      'tagihan_fee_lunas', 'tagihan_fee_lunas_items',
    ]) {
      expect(sql).toContain(
        `DROP POLICY IF EXISTS "Enable read access for authenticated users" ON public.${table};`,
      );
    }
  });

  it('pengeluaran & requests: pemilik atau admin/super_admin', () => {
    for (const name of ['pengeluaran_select_owner_or_admin', 'requests_select_owner_or_admin']) {
      const policy = sql.match(new RegExp(`CREATE POLICY "${name}"[\\s\\S]*?;`))[0];
      expect(policy).toContain('FOR SELECT');
      expect(policy).toContain('auth.uid() = user_id');
      expect(policy).toContain('public.is_admin_or_super_admin()');
    }
  });

  it('tagihan & fee: admin/super_admin saja, tanpa jalur pemilik', () => {
    for (const name of [
      'tagihan_bulanan_select_admin',
      'tagihan_fee_lunas_select_admin',
      'tagihan_fee_lunas_items_select_admin',
    ]) {
      const policy = sql.match(new RegExp(`CREATE POLICY "${name}"[\\s\\S]*?;`))[0];
      expect(policy).toContain('FOR SELECT');
      expect(policy).toContain('public.is_admin_or_super_admin()');
      expect(policy).not.toContain('auth.uid() = user_id');
    }
  });

  it('TIDAK menyentuh SELECT transactions (tahap berikutnya, anti double-booking)', () => {
    expect(sql).not.toMatch(/POLICY[^;]*ON public\.transactions/);
  });

  it('helper role SECURITY DEFINER dengan search_path dipatok', () => {
    const fn = sql.match(/CREATE OR REPLACE FUNCTION public\.is_admin_or_super_admin\(\)[\s\S]*?\$\$;/)[0];
    expect(fn).toContain('SECURITY DEFINER');
    expect(fn).toContain('SET search_path = public');
    expect(fn).toContain("ur.role IN ('admin', 'super_admin')");
  });
});

describe('T3 — master data tulis admin/super_admin', () => {
  it('meng-drop policy tulis longgar persis namanya', () => {
    for (const table of ['karyawan_list', 'marketing_list']) {
      for (const cmd of ['insert', 'update', 'delete']) {
        expect(sql).toContain(
          `DROP POLICY IF EXISTS "Enable ${cmd} for authenticated users" ON public.${table};`,
        );
      }
    }
    for (const cmd of ['insert', 'update', 'delete']) {
      expect(sql).toContain(
        `DROP POLICY IF EXISTS "pengeluaran_categories_${cmd}_authenticated" ON public.pengeluaran_categories;`,
      );
    }
    expect(sql).toContain('DROP POLICY IF EXISTS "Enable insert for all authenticated users" ON public.national_holidays;');
    expect(sql).toContain('DROP POLICY IF EXISTS "Enable update for all authenticated users" ON public.national_holidays;');
  });

  it('membuat 12 policy tulis master khusus admin/super_admin', () => {
    const creates = sql.match(/CREATE POLICY "(karyawan_list|marketing_list|pengeluaran_categories|national_holidays)_(insert|update|delete)_admin"[\s\S]*?;/g) || [];
    expect(creates.length).toBe(12);
    for (const c of creates) {
      expect(c).toContain('public.is_admin_or_super_admin()');
    }
  });

  it('tidak membuat policy tulis master untuk semua authenticated', () => {
    expect(sql).not.toMatch(/CREATE POLICY "Enable (insert|update|delete) for (all )?authenticated users"/);
    expect(sql).not.toMatch(/CREATE POLICY "pengeluaran_categories_(insert|update|delete)_authenticated"/);
  });
});

describe('T2 — guard RPC analytics', () => {
  it('mencakup 21 RPC analytics + ranking', () => {
    const sigs = sql.match(/'public\.get_[a-z_]+\([^']*\)'/g) || [];
    expect(sigs.length).toBe(21);
    expect(sql).toContain("'public.get_profit_per_location(date, date, text)'");
    expect(sql).toContain("'public.get_daily_revenue_trend(date, date, text, integer, integer)'");
    expect(sql).toContain("'public.get_repeat_guests(date, date, text, integer, integer)'");
    expect(sql).toContain("'public.get_marketing_ranking(date, date, integer, integer)'");
  });

  it('guard super_admin bermarker, idempotent, dari definisi live', () => {
    expect(sql).toContain('-- kr-guard-super-admin-v1');
    expect(sql).toContain('IF NOT public.is_super_admin() THEN');
    expect(sql).toContain('pg_get_functiondef(v_oid)');
    expect(sql).toContain('to_regprocedure(v_sig)');
    // Fungsi yang sudah bermarker dilewati; yang tidak ada hanya WARNING.
    expect(sql).toContain('IF position(v_marker in v_def) > 0 THEN');
    expect(sql).toContain('RAISE WARNING');
  });
});

describe('UI pendamping', () => {
  const kamar = readFileSync(resolve(here, '../../src/components/KetersediaanKamar.jsx'), 'utf8');
  const form = readFileSync(resolve(here, '../../src/components/FormTransaksiModern.jsx'), 'utf8');
  const holiday = readFileSync(resolve(here, '../../src/utils/holidayService.js'), 'utf8');

  it('tab Kamar hanya meng-query fee untuk admin/super_admin', () => {
    expect(kamar).toContain("(isAdmin || isSuperAdmin)\n        ? supabase.from('tagihan_fee_lunas')");
    expect(kamar).toContain(': null,');
  });

  it('karyawan memilih marketing dari daftar, tidak menambah nama baru', () => {
    expect(form).toContain('Nama marketing belum ada di daftar? Minta admin menambahkannya.');
    expect(form).not.toContain('handleCreateMarketingKaryawan');
  });

  it('sinkron libur best-effort: penolakan RLS tidak menggagalkan kalender', () => {
    expect(holiday).toContain('sinkron database bukan syarat kalender tampil');
  });
});

describe('docs — verifikasi & rollback', () => {
  it('memuat query verifikasi sebelum/sesudah dan rollback persis', () => {
    expect(docs).toContain('Query verifikasi sebelum');
    expect(docs).toContain('Query verifikasi sesudah');
    expect(docs).toContain('Rollback persis');
    expect(docs).toContain('DROP POLICY IF EXISTS "pengeluaran_select_owner_or_admin" ON public.pengeluaran;');
    expect(docs).toContain('-- kr-guard-super-admin-v1');
  });
});
