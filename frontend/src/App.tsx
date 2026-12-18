import { useRoute, href } from "./router";
import { useApi } from "./api";
import { Overview } from "./pages/Overview";
import { Accounts, AccountDetail } from "./pages/Accounts";
import { Holdings, InstrumentDetail } from "./pages/Holdings";
import { Income } from "./pages/Income";
import { Transactions } from "./pages/Transactions";
import { Imports } from "./pages/Imports";
import { Research } from "./pages/Research";
import { Groups, GroupDetail } from "./pages/Groups";
import { Trade } from "./pages/Trade";

const NAV = [
  ["", "Overview"],
  ["accounts", "Accounts"],
  ["groups", "Groups"],
  ["holdings", "Holdings"],
  ["income", "Income"],
  ["transactions", "Transactions"],
  ["trade", "Trade calculator"],
  ["research", "Research"],
  ["imports", "Imports"],
] as const;

function Page({ route }: { route: string[] }) {
  const [section, id] = route;
  switch (section ?? "") {
    case "":
      return <Overview />;
    case "accounts":
      return id ? <AccountDetail key={id} id={id} /> : <Accounts />;
    case "groups":
      return id ? <GroupDetail key={id} name={id} /> : <Groups />;
    case "holdings":
      return id ? <InstrumentDetail key={id} id={id} /> : <Holdings />;
    case "income":
      return <Income />;
    case "transactions":
      return <Transactions />;
    case "trade":
      return <Trade />;
    case "research":
      return <Research key={id ?? ""} symbol={id} />;
    case "imports":
      return <Imports />;
    default:
      return <p>Page not found.</p>;
  }
}

export function App() {
  const route = useRoute();
  const health = useApi<{ status: string; db: string }>("/api/health");
  return (
    <div class="shell">
      <nav class="nav">
        <h1>Northstar</h1>
        {NAV.map(([path, label]) => (
          <a key={path} href={href(path)} class={(route[0] ?? "") === path ? "active" : ""}>
            {label}
          </a>
        ))}
        <p class="muted" style={{ fontSize: "0.75rem", marginTop: "2rem" }}>
          {health.error ? <span class="error">API unreachable</span> : health.data ? `API ${health.data.status} · DB ${health.data.db}` : "…"}
        </p>
      </nav>
      <main class="main">
        <Page route={route} />
      </main>
    </div>
  );
}
