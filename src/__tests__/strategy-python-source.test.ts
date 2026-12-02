import {describe,expect,it} from "vitest";
import {NextRequest} from "next/server";
import {POST} from "../app/api/ai/builder/generate-graph/route";
import {graphToPython,pythonToGraph} from "../lib/strategy/python-source";
import {readPythonRules} from "../lib/python/read-rules";

describe("AI draft formats",()=>{
  it("produces equivalent graph and Python on explicit generation",async()=>{
    const draft={symbol:"BTC-PERP",timeframe:"1h",direction:"long",entryConditions:[{type:"indicator_threshold",indicator:"RSI",description:"RSI below 30",comparator:"<",threshold:30}],exitConditions:[{type:"indicator_threshold",indicator:"RSI",description:"RSI above 70",comparator:">",threshold:70}]};
    const request=async(format:string)=>{
      const r=await POST(new NextRequest("http://localhost/api/ai/builder/generate-graph",{method:"POST",body:JSON.stringify({draft,format})}));
      expect(r.status).toBe(200);return r.json();
    };
    const graph=(await request("graph")).graph, source=(await request("python")).pythonCode;
    expect(graphToPython(graph)).toBe(source);expect(pythonToGraph(source)?.nodes.length).toBe(graph.nodes.length);
  });
  it("reads ordinary Python quoting and literal variables without executing user code",async()=>{
    const source="def build_strategy(rules):\n    data = {'value': 30}\n    rules.constant('threshold', data, {'x': 0, 'y': 10})\n";
    expect((await readPythonRules(source))?.nodes[0].data).toEqual({value:30});
    expect(await readPythonRules(source+"print('extra behavior')")).toBeNull();
  });
});
