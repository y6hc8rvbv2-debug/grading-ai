// Empty initialization schema. Never put real building or resident records here.
window.SEED = {
  building: { name: '未設定', units: '', period: '' },
  deadlines: [], todos: [],
  finance: {
    asOf: '', kanriSurplus: 0, shuzenBalance: 0, shuzenAfterBudget: 0,
    shuzenPlannedWork: 0, arrearsTotal: 0, contractMonthly: 0,
    contractMonthlyExTax: 0, staffPartsExTax: {},
  },
  arrears: [], settlement: [], contractNotes: [], employees: [],
  rates: {
    healthPct: 0, kaigoPct: 0, pensionPct: 0, kodomoShienPct: 0,
    kodomoKyoshutsuPct: 0, koyoEmpPerMil: 0, koyoErPerMil: 0, rosaiPerMil: 0,
    minWage: 0, shahoHours: 0, koyoHours: 0, payday: 0,
    taxKyuyoMin: 0, taxKiso: 0, taxFuyo: 0,
  },
  hiringChecklist: [], yearlyTasks: [],
};
