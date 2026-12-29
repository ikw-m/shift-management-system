import { useState, useRef } from 'react';
import { format } from 'date-fns';
import { Download, LogOut, Store } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useData } from '../context/DataContext';
import type { ShiftCondition } from '../types';
import { generateShiftExcel, type ShiftExcelShift } from '../utils/generateShiftExcel';
import { APP_VERSION } from '../version';

interface ShiftPrintScreenProps {
  departmentId: string;
  departmentName: string;
  onClose: () => void;
}

const tokyoDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
});

async function loadExportShifts(departmentId: string, year: number, month: number) {
  const firstDay = format(new Date(year, month - 1, 1), 'yyyy-MM-dd');
  const lastDay = format(new Date(year, month, 0), 'yyyy-MM-dd');
  const { data: employees, error } = await supabase.from('employees')
    .select('id,name,color,holiday_management,display_order,admin_type')
    .eq('department_id', departmentId).lte('hire_date', lastDay)
    .or(`retirement_date.is.null,retirement_date.gte.${firstDay}`)
    .order('display_order').order('id');
  if (error) throw error;

  const sortedEmployees = (employees ?? [])
    .filter(employee => employee.admin_type !== 'system_admin')
    .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0))
    .slice(0, 15)
    .map(employee => ({
      id: employee.id, name: employee.name, color: employee.color,
      holidayManagement: employee.holiday_management ?? false,
    }));
  const employeeIds = sortedEmployees.map(employee => employee.id);
  const from = new Date(Date.UTC(year, month - 1, 1, -9)).toISOString();
  const until = new Date(Date.UTC(year, month, 1, -9)).toISOString();
  const shiftsByDay = new Map<string, Map<string, ShiftExcelShift[]>>();
  const pageSize = 500;

  for (let offset = 0; employeeIds.length; offset += pageSize) {
    const { data, error: shiftError } = await supabase.from('availabilities')
      .select('id,employee_id,date,start_time,end_time,shift_type,is_paid_leave')
      .in('employee_id', employeeIds).eq('status', 'approved').gte('date', from).lt('date', until)
      .order('date').order('id').range(offset, offset + pageSize - 1);
    if (shiftError) throw shiftError;
    for (const shift of data ?? []) {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(shift.date) ? shift.date : tokyoDay.format(new Date(shift.date));
      const byEmployee = shiftsByDay.get(day) ?? new Map<string, ShiftExcelShift[]>();
      const shifts = byEmployee.get(shift.employee_id) ?? [];
      shifts.push({
        id: shift.id, startTime: shift.start_time, endTime: shift.end_time,
        shiftType: shift.shift_type || 'karintou', isPaidLeave: shift.is_paid_leave ?? false,
      });
      byEmployee.set(shift.employee_id, shifts);
      shiftsByDay.set(day, byEmployee);
    }
    if ((data?.length ?? 0) < pageSize) break;
  }

  const shiftsForDay = (day: Date) => shiftsByDay.get(format(day, 'yyyy-MM-dd'));
  return {
    sortedEmployees,
    getConfirmedShifts: (employeeId: string, day: Date) => shiftsForDay(day)?.get(employeeId) ?? [],
    getApprovedCount: (day: Date) => Array.from(shiftsForDay(day)?.values() ?? [])
      .filter(shifts => shifts.some(shift => !shift.isPaidLeave)).length,
  };
}

function getCalendarReaders(shiftCondition: ShiftCondition | null) {
  const isHoliday = (date: Date): boolean => {
    if (!shiftCondition || shiftCondition.year !== date.getFullYear()) return false;
    const holidayRow = shiftCondition.rows.find(r => r.type === 'holiday');
    const key = `${date.getMonth() + 1}/${date.getDate()}`;
    return !!(holidayRow && holidayRow.dates.includes(key));
  };

  const isSaleDay = (date: Date): boolean => {
    if (!shiftCondition || shiftCondition.year !== date.getFullYear()) return false;
    const key = `${date.getMonth() + 1}/${date.getDate()}`;
    return ['springSale', 'summerSale', 'winterSale'].some(type => {
      const row = shiftCondition.rows.find(r => r.type === type);
      return row ? row.dates.includes(key) : false;
    });
  };

  const getRequiredStaffCount = (date: Date): number => {
    if (!shiftCondition || shiftCondition.year !== date.getFullYear()) return 0;
    const key = `${date.getMonth() + 1}/${date.getDate()}`;
    for (const type of ['springSale', 'summerSale', 'winterSale'] as const) {
      const row = shiftCondition.rows.find(r => r.type === type);
      if (row && row.dates.includes(key)) return row.requiredStaff;
    }
    if (isHoliday(date)) {
      const row = shiftCondition.rows.find(r => r.type === 'holiday');
      return row ? row.requiredStaff : 0;
    }
    const dayTypeMap: Record<number, string> = { 0: 'sunday', 1: 'monday', 2: 'tuesday', 3: 'wednesday', 4: 'thursday', 5: 'friday', 6: 'saturday' };
    const row = shiftCondition.rows.find(r => r.type === dayTypeMap[date.getDay()]);
    return row ? row.requiredStaff : 0;
  };

  return { isHoliday, isSaleDay, getRequiredStaffCount };
}

export function ShiftPrintScreen({ departmentId, departmentName, onClose }: ShiftPrintScreenProps) {
  const { getShiftCondition, getDailyNotesForMonth, getMonthlyProcedure } = useData();
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);
  const [downloading, setDownloading] = useState(false);
  const inProgress = useRef(false);
  const yearOptions = Array.from({ length: 5 }, (_, i) => today.getFullYear() - 2 + i);

  const handleDownload = async () => {
    if (inProgress.current || !departmentId) return;
    inProgress.current = true;
    setDownloading(true);
    try {
      const [shifts, shiftCondition, notes, procedures] = await Promise.all([
        loadExportShifts(departmentId, year, month),
        getShiftCondition(year, departmentId),
        getDailyNotesForMonth(year, month, departmentId),
        getMonthlyProcedure(year, month, departmentId),
      ]);
      await generateShiftExcel({
        departmentName,
        year,
        month,
        ...shifts,
        ...getCalendarReaders(shiftCondition),
        dailyNotes: Object.fromEntries(Object.entries(notes).map(([day, note]) => [
          new Date(`${day}T00:00:00`).toISOString(), note,
        ])),
        procedures,
      });
    } catch (e) {
      alert('ダウンロードに失敗しました。');
    } finally {
      inProgress.current = false;
      setDownloading(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-xs mx-4">
        {/* ヘッダー */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
          <div className="flex items-center gap-2">
            <div className="p-1.5 bg-gradient-to-br from-indigo-500 to-purple-500 rounded-lg shadow">
              <Download className="w-4 h-4 text-white" />
            </div>
            <div>
              <div className="flex items-baseline gap-1.5">
                <span className="font-bold text-gray-800 text-sm">シフト管理表出力</span>
                <span className="text-xs text-gray-400">{APP_VERSION}</span>
              </div>
              {departmentName && (
                <div className="flex items-center gap-1 text-xs font-bold text-indigo-700 mt-0.5">
                  <Store className="w-3 h-3" />{departmentName}
                </div>
              )}
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 transition-colors" title="閉じる">
            <LogOut className="w-4 h-4 text-gray-600" />
          </button>
        </div>

        {/* 年月選択 */}
        <div className="px-4 pt-4 pb-2 flex items-center gap-2">
          <select aria-label="対象年" value={year} disabled={downloading} onChange={e => setYear(Number(e.target.value))}
            className="flex-1 px-3 py-2 text-sm rounded-lg border border-indigo-200 bg-white text-gray-700 font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500">
            {yearOptions.map(y => <option key={y} value={y}>{y}年</option>)}
          </select>
          <select aria-label="対象月" value={month} disabled={downloading} onChange={e => setMonth(Number(e.target.value))}
            className="flex-1 px-3 py-2 text-sm rounded-lg border border-indigo-200 bg-white text-gray-700 font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500">
            {Array.from({ length: 12 }, (_, i) => i + 1).map(m => <option key={m} value={m}>{m}月</option>)}
          </select>
        </div>

        {/* 説明テキスト */}
        <div className="px-4 pb-2">
          <p className="text-xs text-gray-500 leading-relaxed">
            前半・後半それぞれのデザイン版とテキスト版、計4シートのExcelファイルをダウンロードします。
          </p>
        </div>

        {/* ダウンロードボタン */}
        <div className="px-4 pb-4 mt-1">
          <button
            onClick={handleDownload}
            disabled={downloading}
            className="flex items-center justify-center gap-2 w-full py-3 bg-gradient-to-r from-emerald-600 to-green-600 text-white rounded-xl text-sm font-semibold hover:shadow-lg transition-all shadow-md disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <Download className="w-4 h-4" />
            {downloading ? '生成中...' : 'Excelダウンロード'}
          </button>
        </div>
      </div>
    </div>
  );
}
