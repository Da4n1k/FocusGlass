import React from 'react';
import { AlertTriangle, CheckCircle2, ShieldCheck } from 'lucide-react';
import { ELECTRODE_RESISTANCE_LIMITS_KOHM } from '../../services/signalQuality';

const rows = [
  { channel: 'T3', position: 'левый висок', limit: ELECTRODE_RESISTANCE_LIMITS_KOHM.t3.maxUsable },
  { channel: 'T4', position: 'правый висок', limit: ELECTRODE_RESISTANCE_LIMITS_KOHM.t4.maxUsable },
  { channel: 'O1', position: 'затылок слева', limit: ELECTRODE_RESISTANCE_LIMITS_KOHM.o1.maxUsable },
  { channel: 'O2', position: 'затылок справа', limit: ELECTRODE_RESISTANCE_LIMITS_KOHM.o2.maxUsable },
];

export const SignalQualityGuide: React.FC = () => (
  <section className="space-y-4" aria-labelledby="signal-quality-title">
    <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 space-y-4">
      <div className="flex items-start gap-3">
        <div className="rounded-xl bg-emerald-400/10 p-2 text-emerald-300">
          <ShieldCheck className="h-5 w-5" />
        </div>
        <div>
          <h3 id="signal-quality-title" className="text-sm font-semibold text-white">
            Контроль качества сигнала
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Допустимые пороги сопротивления для сухих электродов BrainBit. Импеданс измеряется в кОм
            и проверяется перед включением обратной связи и во время калибровки.
          </p>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-white/10">
        <table className="w-full text-left text-xs">
          <thead className="bg-white/5 text-[10px] uppercase tracking-wide text-slate-400">
            <tr>
              <th className="px-3 py-2">Электрод</th>
              <th className="px-3 py-2">Расположение</th>
              <th className="px-3 py-2 text-right">Максимум в норме</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.channel} className="border-t border-white/5">
                <td className="px-3 py-2 font-mono font-bold text-white">{row.channel}</td>
                <td className="px-3 py-2 text-slate-400">{row.position}</td>
                <td className="px-3 py-2 text-right font-mono text-cyan-200">
                  ≤ {row.limit} кОм
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-2 sm:grid-cols-3 text-[11px]">
        <div className="rounded-lg border border-emerald-400/20 bg-emerald-500/5 p-3">
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Хороший контакт
          </div>
          <p className="leading-relaxed text-slate-400">
            0–500 кОм: оптимально. Значения до 800 кОм остаются рабочими.
          </p>
        </div>
        <div className="rounded-lg border border-amber-400/20 bg-amber-500/5 p-3">
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5" />
            Пограничный
          </div>
          <p className="leading-relaxed text-slate-400">
            500–800 кОм: допустимо; поправьте посадку обруча и проверьте стабильность контакта.
          </p>
        </div>
        <div className="rounded-lg border border-rose-400/20 bg-rose-500/5 p-3">
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-rose-200">
            <AlertTriangle className="h-3.5 w-3.5" />
            Обрыв / отказ
          </div>
          <p className="leading-relaxed text-slate-400">
            &gt;800 кОм, пустое (null/NaN), отрицательное значение или quality=false: канал
            непригоден.
          </p>
        </div>
      </div>

      <div className="space-y-2 rounded-lg border border-white/5 bg-black/20 p-3 text-[11px] leading-relaxed text-slate-300">
        <h4 className="font-semibold text-white">Фильтрация артефактов и отбраковка кадров</h4>
        <ul className="list-disc space-y-1 pl-4 text-slate-400">
          <li>
            Сначала формируются биполярные пары O1−T3 и O2−T4, затем применяется режекторный фильтр
            50 Гц и полосовой фильтр 1.5–35 Гц. Пороги проверяются для каждой отфильтрованной пары.
          </li>
          <li>
            Скачок &gt;75 мкВ за отсчёт или амплитуда &gt;110 мкВ помечают сторону как артефактную.
            Повреждённая сторона исключается из спектрального анализа; при артефакте на обеих
            сторонах кадр не обновляет обратную связь.
          </li>
          <li>
            Флаг артефакта из записи сохраняется при воспроизведении. Кадры с артефактами, потерей
            любого электрода или сопротивлением выше порога исключаются из калибровки.
          </li>
          <li>
            Если устаревший кадр SDK не содержит импеданса, используются биты качества контакта.
            Значение null при явном замере сопротивления означает обрыв контакта.
          </li>
        </ul>
      </div>

      <p className="text-[10px] leading-relaxed text-slate-500">
        Предел 800 кОм — консервативный проектный порог, а не сертифицированная спецификация
        производителя или медицинский стандарт. Сверяйте допуски с документацией устройства и
        эталонными записями вашей версии NeuroSDK2. FocusGlass — инструмент БОС и тестирования, не
        являющийся системой медицинской диагностики.
      </p>
    </div>
  </section>
);
