import React, { useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/use-toast';
import {
  getDeviceId,
  setDeviceName,
  shouldPromptDeviceName,
  snoozeDeviceNamePrompt,
} from '@/lib/deviceIdentity';

// Muncul sekali setelah login bila HP ini belum punya nama perangkat.
// Karena semua karyawan memakai satu akun, nama inilah yang membedakan
// siapa yang beraksi di log aktivitas. Bisa ditunda (diingatkan lagi
// besok), tidak menghalangi kerja.
export default function DeviceNamePrompt() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');

  useEffect(() => {
    getDeviceId(); // pastikan device_id terbuat sejak awal sesi
    if (shouldPromptDeviceName()) {
      const t = setTimeout(() => setOpen(true), 1200);
      return () => clearTimeout(t);
    }
  }, []);

  const handleSave = () => {
    const clean = name.trim();
    if (!clean) {
      toast({ title: 'Isi nama perangkat dulu', description: 'Contoh: HP Budi — Skyhouse', variant: 'destructive' });
      return;
    }
    setDeviceName(clean);
    setOpen(false);
    toast({ title: 'Nama perangkat disimpan ✅', description: clean });
  };

  const handleLater = () => {
    snoozeDeviceNamePrompt();
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) handleLater(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Smartphone className="h-5 w-5 text-blue-600" /> Nama perangkat ini
          </DialogTitle>
          <DialogDescription>
            Semua karyawan memakai satu akun, jadi nama HP ini yang dipakai untuk
            membedakan aktivitas di log. Isi sekali saja, contoh:{' '}
            <span className="font-semibold">HP Budi — Skyhouse</span>.
          </DialogDescription>
        </DialogHeader>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') handleSave(); }}
          placeholder="HP Budi — Skyhouse"
          maxLength={80}
          className="h-11 w-full rounded-lg border border-slate-300 px-3 text-sm outline-none focus:border-blue-500"
          autoFocus
        />
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={handleLater}>Nanti saja</Button>
          <Button type="button" onClick={handleSave}>Simpan</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
