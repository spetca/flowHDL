"""Inspectable NCO building stages composed only of ordinary Flow blocks."""
import math
from copy import deepcopy


def validate_address_parameters(parameters):
    if parameters["addressBits"] > parameters["phaseWidth"]:
        raise ValueError("addressBits must not exceed phaseWidth")


def build_address_graph(parameters):
    """Decode upper phase bits into endpoint-inclusive quarter-wave addresses.

    This is graph construction, not runtime simulation. The two address paths
    and their sign metadata receive equal register depth.
    """
    width, bits, registers = (parameters[key] for key in ("phaseWidth", "addressBits", "registers"))
    offset_bits = bits - 2
    address_width = offset_bits + 1  # Includes endpoint Q = 2**offset_bits.
    nodes, edges = [], []

    def port(id, width):
        return {"id":id, "name":id, "widthValue":width, "minWidth":1, "maxWidth":512,
                "signed":False, "dataType":"int", "fractionBits":0, "parallelization":1}

    def node(id, kind, inputs, output_width, x, y=0, params=None):
        nodes.append({"id":id,"type":"defaultNode","position":{"x":x,"y":y},"data":{
            "id":kind,"name":id,"type":"defaultNode","icon":kind,"description":"Generated NCO address stage",
            "inputPorts":[port(name,size) for name,size in inputs],
            "outputPorts":[] if output_width is None else [port("dout_0",output_width)],
            "params":[{"id":key,"name":key,"value":value} for key,value in (params or {}).items()]}})

    def wire(source, target, handle="din_0"):
        edges.append({"id":f"{source}__{target}__{handle}","type":"default","source":source,
                      "sourceHandle":"dout_0","target":target,"targetHandle":handle})

    def slice(id, source, source_width, lo, hi, x, y=0):
        node(id,"bitSlice",[("din_0",source_width)],hi-lo+1,x,y,{"lo":lo,"hi":hi})
        wire(source,id)

    node("phase","inPort",[],width,0)
    slice("offset","phase",width,width-bits,width-3,180)
    slice("quadrant_low","phase",width,width-2,width-2,180,120)
    slice("quadrant_high","phase",width,width-1,width-1,180,240)
    node("zero","constant",[],1,180,-120,{"value":0})
    node("endpoint","constant",[],address_width,360,-120,{"value":1 << offset_bits})
    node("wide_offset","bitConcat",[("din_0",1),("din_1",offset_bits)],address_width,360,0,{"numInputs":2})
    wire("zero","wide_offset"); wire("offset","wide_offset","din_1")
    node("reflect","subtractor",[("din_0",address_width),("din_1",address_width)],address_width+1,540)
    wire("endpoint","reflect"); wire("wide_offset","reflect","din_1")
    slice("reflected_address","reflect",address_width+1,0,address_width-1,720)
    for name, high, low, y in [("sin_address","reflected_address","wide_offset",0),
                                ("cos_address","wide_offset","reflected_address",120)]:
        node(name,"mux2",[("sel",1),("din_0",address_width),("din_1",address_width)],address_width,900,y)
        wire("quadrant_low",name,"sel"); wire(high,name); wire(low,name,"din_1")
    node("cos_sign","logicalXor",[("din_0",1),("din_1",1)],1,720,240)
    wire("quadrant_high","cos_sign"); wire("quadrant_low","cos_sign","din_1")
    for index,(name,source,size) in enumerate([
        ("sin_addr","sin_address",address_width),("cos_addr","cos_address",address_width),
        ("sin_negative","quadrant_high",1),("cos_negative","cos_sign",1),
    ]):
        node(name+"_pipe","delay",[("din_0",size)],size,1080,index*120,{"delay":registers,"initialValue":0})
        wire(source,name+"_pipe")
        node(name,"outPort",[("din_0",size)],None,1260,index*120)
        wire(name+"_pipe",name)
    return {"format":"flow-ir","formatVersion":2,"id":"module","name":"nco_address",
            "description":"Quarter-wave NCO address/sign decoder; not a complete oscillator",
            "icon":"DDS","params":[],"combinatorial":registers==0,"parallelization":1,"hdl":"",
            "graph":{"nodes":nodes,"edges":edges}}


def build_phase_to_complex_graph(parameters):
    """Phase-to-amplitude converter; still no accumulator or second simulator."""
    bits, amplitude = parameters["addressBits"], parameters["amplitudeWidth"]
    module = build_address_graph({"phaseWidth":parameters["phaseWidth"], "addressBits":bits,
                                  "registers":parameters["addressRegisters"]})
    graph = module["graph"]
    outputs = {"sin_addr","cos_addr","sin_negative","cos_negative"}
    graph["nodes"] = [node for node in graph["nodes"] if node["id"] not in outputs]
    graph["edges"] = [edge for edge in graph["edges"] if edge["target"] not in outputs]
    q, peak = 1 << (bits-2), (1 << (amplitude-1))-1
    table = [round(peak * math.sin(index * math.pi / (2*q))) for index in range(q+1)]
    table[0], table[-1] = 0, peak  # Explicit axis endpoints, independent of libm approximations.
    words = ",".join(map(str,table))

    def port(id, width=amplitude, signed=True, complex=False):
        return {"id":id,"name":id,"widthValue":width,"signed":signed,"parallelization":1,
                "dataType":"complex" if complex else "fixed" if signed else "int",
                "fractionBits":amplitude-1 if signed else 0,"minWidth":1,"maxWidth":512}

    def node(id, kind, inputs, outputs, x, y, params=None):
        graph["nodes"].append({"id":id,"type":"defaultNode","position":{"x":x,"y":y},"data":{
            "id":kind,"name":id,"type":"defaultNode","icon":kind,"description":"Generated phase-to-amplitude stage",
            "inputPorts":inputs,"outputPorts":outputs,
            "params":[{"id":key,"name":key,"value":value} for key,value in (params or {}).items()]}})

    def wire(source,target,handle="din_0"):
        graph["edges"].append({"id":f"{source}__{target}__{handle}","type":"default","source":source,
                              "sourceHandle":"dout_0","target":target,"targetHandle":handle})

    for index,component in enumerate(("cos","sin")):
        y=index*240
        node(component+"_rom","rom",[port("din_0",bits-1,False)],[port("dout_0")],1260,y,{"words":words})
        wire(component+"_addr_pipe",component+"_rom")
        node(component+"_sign_delay","delay",[port("din_0",1,False)],[port("dout_0",1,False)],1260,y+100,
             {"delay":1,"initialValue":0})
        wire(component+"_negative_pipe",component+"_sign_delay")
        node(component+"_negative_value","gain",[port("din_0")],[port("dout_0")],1440,y,{"gain":-1})
        wire(component+"_rom",component+"_negative_value")
        node(component+"_signed","mux2",[port("sel",1,False),port("din_0"),port("din_1")],[port("dout_0")],1620,y)
        wire(component+"_sign_delay",component+"_signed","sel")
        wire(component+"_negative_value",component+"_signed")
        wire(component+"_rom",component+"_signed","din_1")
        node(component+"_output_pipe","delay",[port("din_0")],[port("dout_0")],1800,y,
             {"delay":parameters["outputRegisters"],"initialValue":0})
        wire(component+"_signed",component+"_output_pipe")
    if parameters["splitOutput"]:
        for index,(name,component) in enumerate((("y_re","cos"),("y_im","sin"))):
            node(name,"outPort",[port("din_0")],[],1980,index*240)
            wire(component+"_output_pipe",name)
    else:
        node("complex_output","realImagToComplex",[port("din_0"),port("din_1")],[port("dout_0",complex=True)],1980,0)
        wire("cos_output_pipe","complex_output")
        wire("sin_output_pipe","complex_output","din_1")
        node("y","outPort",[port("din_0",complex=True)],[],2160,0)
        wire("complex_output","y")
    module.update(name="phase_to_complex", description="Quarter-wave phase-to-complex converter; input is phase, not a tuning word",
                  combinatorial=False)
    return module


def build_nco_graph(parameters):
    """Free-running accumulator plus inspectable phase-converter subsystem.

    The converter captures pre-edge phase; accumulation happens on the same edge.
    Do not insert configurable registers into the accumulator feedback recurrence.
    """
    converter = build_phase_to_complex_graph(parameters)
    width = parameters["phaseWidth"]

    def phase_port(id):
        return {"id":id,"name":id,"widthValue":width,"minWidth":1,"maxWidth":512,
                "signed":False,"dataType":"int","fractionBits":0,"parallelization":1}

    def node(id,kind,inputs,outputs,x,y=0,params=None):
        return {"id":id,"type":"defaultNode","position":{"x":x,"y":y},"data":{
            "id":kind,"name":id,"type":"defaultNode","icon":kind,"description":"Generated free-running NCO stage",
            "inputPorts":inputs,"outputPorts":outputs,
            "params":[{"id":key,"name":key,"value":value} for key,value in (params or {}).items()]}}

    def edge(source,target,source_handle="dout_0",target_handle="din_0"):
        return {"id":f"{source}_{source_handle}__{target}_{target_handle}","type":"default",
                "source":source,"sourceHandle":source_handle,"target":target,"targetHandle":target_handle}

    child_outputs = [item for item in converter["graph"]["nodes"] if item["data"]["id"]=="outPort"]
    output_ports = []
    for index,item in enumerate(child_outputs):
        original = item["data"]["inputPorts"][0]
        output_ports.append({**deepcopy(original),"id":f"dout_{index}","name":item["id"],
                             "boundaryRef":{"nodeId":item["id"],"portId":original["id"]}})
    child = node("converter","module",[{**phase_port("din_0"),"boundaryRef":{"nodeId":"phase","portId":"dout_0"}}],output_ports,420)
    child["data"].update(graph=converter["graph"],name="phase_to_complex",icon="DDS",
                         description="Inspect quarter-wave address, ROM and sign pipelines")
    nodes = [node("tuning","inPort",[],[phase_port("dout_0")],0),
             node("phase","accumulator",[phase_port("din_0")],[phase_port("dout_0")],210,
                  params={"initialValue":0,"useClockEnable":False,"useLocalReset":False}),child]
    edges = [edge("tuning","phase"),edge("phase","converter")]
    for index,item in enumerate(child_outputs):
        nodes.append(node(item["id"],"outPort",[deepcopy(item["data"]["inputPorts"][0])],[],660,index*120))
        edges.append(edge("converter",item["id"],f"dout_{index}"))
    return {"format":"flow-ir","formatVersion":2,"id":"module","name":"nco_complex",
            "description":"Free-running hierarchical NCO: unsigned modulo tuning word, complex output",
            "icon":"DDS","params":[],"combinatorial":False,"parallelization":1,"hdl":"",
            "graph":{"nodes":nodes,"edges":edges}}


def build_controlled_nco_graph(parameters):
    """Version 2: dynamic offset and local reset with a visible pipeline flush.

    ROM/address internals keep clocking. A resettable valid pipeline masks their
    outputs until all pre-reset samples have left; no hidden simulator behavior.
    """
    module = build_nco_graph(parameters)
    graph = module['graph']; nodes = graph['nodes']; edges = graph['edges']
    phase = next(n for n in nodes if n['id'] == 'phase')
    def port(id, width=parameters['phaseWidth']):
        return dict(id=id,name=id,widthValue=width,minWidth=1,maxWidth=512,
                    signed=False,dataType='int',fractionBits=0,parallelization=1)
    def node(id,kind,inputs,outputs,x,y,params=None):
        value=dict(id=id,type='defaultNode',position=dict(x=x,y=y),data=dict(
            id=kind,name=id,type='defaultNode',icon=kind,inputPorts=inputs,outputPorts=outputs,
            params=[dict(id=k,name=k,value=v) for k,v in (params or {}).items()]))
        nodes.append(value)
        return value
    def wire(source,target,handle='din_0',source_handle='dout_0'):
        edges.append(dict(id=f'{source}_{source_handle}__{target}_{handle}',type='default',
                          source=source,target=target,sourceHandle=source_handle,targetHandle=handle))
    node('phase_offset','inPort',[],[port('dout_0')],0,140)
    node('phase_reset','inPort',[],[port('dout_0',1)],0,280)
    phase['data']['inputPorts'].append(port('reset',1))
    for p in phase['data']['params']:
        if p['id']=='useLocalReset': p['value']=True
    wire('phase_reset','phase','reset')
    width=parameters['phaseWidth']
    node('offset_sum','adder',[port('din_0'),port('din_1')],[port('dout_0',width+1)],210,140)
    node('offset_wrap','bitSlice',[port('din_0',width+1)],[port('dout_0')],350,140,
         {'lo':0,'hi':width-1})
    wire('phase','offset_sum'); wire('phase_offset','offset_sum','din_1'); wire('offset_sum','offset_wrap')
    edges[:] = [e for e in edges if not (e['source']=='phase' and e['target']=='converter')]
    wire('offset_wrap','converter')
    latency=parameters['addressRegisters']+1+parameters['outputRegisters']
    node('valid_one','constant',[],[port('dout_0',1)],210,300,{'value':1})
    node('pipeline_valid','delay',[port('din_0',1),port('reset',1)],[port('dout_0',1)],420,300,
         {'delay':latency,'initialValue':0,'useLocalReset':True,'useClockEnable':False})
    wire('valid_one','pipeline_valid'); wire('phase_reset','pipeline_valid','reset')
    for index,output in enumerate([n for n in nodes if n['data']['id']=='outPort']):
        data_port=deepcopy(output['data']['inputPorts'][0])
        def data(id): return {**data_port,'id':id,'name':id}
        zero=f'output_zero_{index}'; gate=f'output_gate_{index}'
        # A real zero is composed into complex form when needed by normal lowering.
        node(zero,'constant',[],[data('dout_0')],600,300+index*160,{'value':0})
        node(gate,'mux2',[port('sel',1),data('din_0'),data('din_1')],[data('dout_0')],780,index*160)
        edges[:] = [e for e in edges if e['target']!=output['id']]
        wire('pipeline_valid',gate,'sel'); wire('converter',gate,'din_0',f'dout_{index}')
        wire(zero,gate,'din_1'); wire(gate,output['id'])
        output['position']={'x':960,'y':index*160}
    module['description']='Controllable hierarchical NCO: tuning word, phase offset and synchronous local reset'
    return module
