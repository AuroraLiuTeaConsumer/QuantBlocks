/**
 * TwoPaneChart — thin re-export shim.
 *
 * The implementation has moved to MultiPaneChart. This file keeps existing
 * imports working during the transition:
 *
 *   import { TwoPaneChart, type TwoPaneChartHandle } from "./TwoPaneChart"
 */
export {
  MultiPaneChart as TwoPaneChart,
  type MultiPaneChartHandle as TwoPaneChartHandle,
  type BarItem,
  type EquityPoint,
  type PricePoint,
  type ChartTrade,
  type ChartMarker,
  type PaneSeriesConfig,
  type IndicatorPaneConfig,
} from "./MultiPaneChart";
