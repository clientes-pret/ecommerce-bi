// deno test reposicion/tests/js/cobros_lib_test.js
import { armarCuenta, mesesDisponibles, mesInicial, situacion } from "../../dashboard/revendedores/cobros-lib.js";

const igual = (a, b, q) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${q}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); };
const v = (creado_at, cantidad, precio_mayorista, estado = "descontada") => ({ creado_at, sku: "A", titulo: "A", cantidad, precio_mayorista, estado });
const mes = (d) => d.slice(0, 7);
const ventas = [v("2026-11-20", 1, 100), v("2026-12-05", 2, 100), v("2026-12-06", 9, 100, "cancelada"), v("2027-01-01", 1, 50)];
const cuenta = (pagos) => armarCuenta({ id: 1 }, ventas, pagos, mes);

Deno.test("meses: del más nuevo al más viejo, con el actual aunque no tenga ventas; abre el último cerrado", () => {
  const m = mesesDisponibles([cuenta([])], "2027-02");
  igual(m, ["2027-02", "2027-01", "2026-12", "2026-11"], "meses");
  igual(mesInicial(m, "2027-01"), "2026-12", "inicial");
  igual(mesInicial(["2027-01"], "2027-01"), "2027-01", "sin cerrados");
});

Deno.test("situacion: los pagos cubren primero lo más viejo", () => {
  const dic = (pagos) => { const s = situacion(cuenta(pagos), "2026-12"); return [s.total, s.pendiente, s.estado]; };
  igual(dic([]), [200, 200, "pendiente"], "sin pagos");
  igual(dic([{ fecha: "2026-12-10", monto: 100 }]), [200, 200, "pendiente"], "solo alcanza para noviembre");
  igual(dic([{ fecha: "2027-01-02", monto: 250 }]), [200, 50, "parcial"], "parcial");
  igual(dic([{ fecha: "2027-01-02", monto: 250 }, { fecha: "2027-01-02", monto: "900" }]), [200, 0, "cobrada"], "de más");
  igual(situacion(cuenta([]), "2026-10").estado, "sin-oc", "mes sin ventas");
});

Deno.test("lo pendiente de todos los meses suma el saldo", () => {
  const c = cuenta([{ fecha: "2026-12-10", monto: 170 }]);
  igual(c.meses.reduce((s, m) => s + situacion(c, m.mes).pendiente, 0), 350 - 170, "saldo");
});
