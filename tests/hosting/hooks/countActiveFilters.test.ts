import { describe, test, expect } from "vitest";
import { countActiveFilters, type ActiveFiltersState } from "@/features/search/hooks/searchBarTypes";

const vuoti: ActiveFiltersState = {
  filterGrado: "",
  filterSezione: "",
  filterTipo: "",
  filterTipologia: "",
  startDate: "",
  endDate: "",
};

describe("countActiveFilters", () => {
  test("nessun filtro impostato", () => {
    expect(countActiveFilters(vuoti)).toBe(0);
  });

  test("conta ogni filtro che restringe i risultati", () => {
    expect(
      countActiveFilters({
        filterGrado: "Cassazione Penale",
        filterSezione: "SEZIONE 1",
        filterTipo: "Massima",
        filterTipologia: "Sentenza",
        startDate: "2020-01-01",
        endDate: "",
      })
    ).toBe(5);
  });

  test("data iniziale e finale contano come un solo filtro di periodo", () => {
    expect(countActiveFilters({ ...vuoti, startDate: "2020-01-01", endDate: "2021-01-01" })).toBe(1);
    expect(countActiveFilters({ ...vuoti, endDate: "2021-01-01" })).toBe(1);
  });
});
