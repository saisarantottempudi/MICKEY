// Launcher tile text. Pure: no DOM. Each module's figures come from that module's own view-model, so a
// tile can't disagree with the screen it opens.
import { homeViewModel } from './home-vm.js';
import { homeHabitsVm } from './habits-vm.js';
import { todosDetail } from './todos-vm.js';
import { formatMoney } from '../format.js';

function cashflowDetail(state, todayIso) {
  const vm = homeViewModel(state, todayIso);
  if (vm.isEmpty) return 'No accounts yet';
  if (!Number.isFinite(vm.safeToSpend)) return 'Open to see your money';
  return `${formatMoney(vm.safeToSpend, vm.currency)} safe to spend`;
}

function habitsDetail(state, todayIso) {
  const { items, hasHabits } = homeHabitsVm(state, todayIso);
  if (!hasHabits) return 'No habits yet';
  if (!items.length) return 'Nothing scheduled today';
  const done = items.filter((i) => i.status.tone === 'done').length;
  if (done < items.length) return `${done} of ${items.length} done today`;
  return items.length === 1 ? 'All done today' : `All ${items.length} done today`;
}

/** The launcher is the way into every module: one that can't be summed up must not take the rest down. */
function detail(fn, fallback) {
  try { return fn(); } catch (e) {
    console.warn('launcher status failed', e);
    return fallback;
  }
}

/** {cashflow, habits, todos}, each {line: the module's name, detail: how it stands today}. */
export function launcherStatus(state, todayIso) {
  return {
    cashflow: { line: 'Cashflow', detail: detail(() => cashflowDetail(state, todayIso), 'Open to see your money') },
    habits: { line: 'Habit Tracker', detail: detail(() => habitsDetail(state, todayIso), 'Open to see your habits') },
    todos: { line: 'To-dos', detail: detail(() => todosDetail(state, todayIso), 'Open to see your to-dos') },
  };
}
