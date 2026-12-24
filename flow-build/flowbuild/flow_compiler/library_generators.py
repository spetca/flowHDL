"""Allowlisted, deterministic graph construction; no project-supplied code executes."""
from functools import partial
from copy import deepcopy
from flow_compiler.dsp_graphs import build_counter, counter_summary, validate_counter
from dataclasses import dataclass
import hashlib
import json
from typing import Callable

from flow_compiler.ir_schema import normalize_and_validate_ir
from flow_compiler.nco_graphs import build_address_graph, validate_address_parameters, build_phase_to_complex_graph, build_nco_graph, build_controlled_nco_graph
from flow_compiler.fir_graphs import build_fir_graph, validate_fir_parameters, fir_summary
from flow_compiler.lms_graphs import build_lms_graph, validate_lms_parameters, lms_summary
from flow_compiler.fft_graphs import build_fft_graph, validate_fft_parameters, fft_summary
from flow_compiler.arithmetic_graphs import (build_divider_graph, validate_divider_parameters, divider_summary,
                                             build_sqrt_graph, validate_sqrt_parameters, sqrt_summary,
                                             build_booth_graph, validate_booth_parameters, booth_summary,
                                             build_csd_multiplier_graph, validate_csd_parameters, csd_summary,
                                             build_carry_save_graph, validate_csa_parameters, csa_summary,
                                             build_ripple_adder_graph, validate_ripple_parameters, ripple_summary,
                                             build_code_convert_graph, validate_code_parameters, code_summary, CODE_MODES,
                                             build_da_fir_graph, validate_da_parameters, da_summary,
                                             build_reciprocal_graph, validate_reciprocal_parameters, reciprocal_summary,
                                             build_cordic_unified_graph, validate_cordic_unified_parameters, cordic_unified_summary)
from flow_compiler.fir_serial_graphs import build_serial_fir_graph, validate_serial_fir_parameters, serial_fir_summary
from flow_compiler.lowpass_iir_graphs import build_lowpass_iir_graph, validate_lowpass_iir_parameters, lowpass_iir_summary
from flow_compiler.dsp_graphs import (build_boxcar_graph, validate_boxcar_parameters, boxcar_summary,
                                      build_cic_decimator_graph, validate_cic_parameters, cic_summary,
                                      build_cordic_rotator_graph, validate_cordic_parameters, cordic_summary,
                                      build_iir_average_graph, validate_iir_average_parameters, iir_average_summary,
                                      build_halfband_graph, validate_halfband_parameters, halfband_summary,
                                      build_lfsr_scrambler_graph, validate_lfsr_scrambler_parameters, lfsr_scrambler_summary,
                                      build_dds_synthesizer_graph, validate_dds_parameters, dds_summary,
                                      build_waveform_generator_graph, validate_waveform_parameters, waveform_summary,
                                      build_quadrature_oscillator_graph, validate_quadrature_parameters, quadrature_summary,
                                      build_parallel_fir_graph, validate_parallel_fir_parameters, parallel_fir_summary)

GENERATOR_ID = "flow.complex_pipeline"
GENERATOR_VERSION = "1.0.0"
PARAMETERS = {
    "width": {"type": "integer", "minimum": 2, "maximum": 32, "default": 16},
    "fractionBits": {"type": "integer", "minimum": 0, "maximum": 31, "default": 15},
    "lanes": {"type": "integer", "minimum": 1, "maximum": 8, "default": 1},
    "stages": {"type": "array", "minItems": 1, "maxItems": 8,
               "items": {"type": "integer", "minimum": 0, "maximum": 8}, "default": [1, 1]},
    "splitOutput": {"type": "boolean", "default": False},
}


def generator_catalog():
    return [{"id": id, "version": version, "name": definition.name,
             "description": definition.description, "parameters": deepcopy(definition.parameters),
             "constraints": list(definition.constraints), "implementation": "graph", "synthesisQualified": False,
             "resizable": list(definition.resizable), "latencyLabel": definition.latency_label,
             "latencyUnit": definition.latency_unit, "showDetails": definition.show_details}
            for (id, version), definition in sorted(GENERATORS.items())]


def _check(value, spec, name):
    kind = spec["type"]
    if kind == "integer":
        valid = type(value) is int and spec["minimum"] <= value <= spec["maximum"]
    elif kind == "boolean":
        valid = type(value) is bool
    elif kind == 'string':
        valid = isinstance(value, str) and len(value) <= spec.get('maxLength',8192)
    elif kind == 'enum':
        valid = isinstance(value, str) and value in spec['allowed']
    else:
        valid = isinstance(value, list) and spec["minItems"] <= len(value) <= spec["maxItems"]
        if valid:
            for item in value:
                _check(item, spec["items"], name)
    if not valid:
        raise ValueError(f"Invalid parameter '{name}': expected {spec}")


def _pipeline(parameters):
    def port(id, complex=True):
        return {"id": id, "name": id, "description": "", "minWidth": 1, "maxWidth": 512,
                "widthValue": parameters["width"], "signed": True, "parallelization": parameters["lanes"],
                "dataType": "complex" if complex else ("fixed" if parameters["fractionBits"] else "int"),
                "fractionBits": parameters["fractionBits"]}

    def node(id, kind, inputs, outputs, x, params=None, y=0):
        return {"id": id, "type": "defaultNode", "position": {"x": x, "y": y},
                "data": {"id": kind, "type": "defaultNode", "name": id,
                         "description": "Generated complex pipeline stage", "icon": "z^n" if kind == "delay" else id,
                         "inputPorts": inputs, "outputPorts": outputs, "params": params or []}}

    def edge(source, target, source_port="dout_0", target_port="din_0"):
        return {"id": f"{source}_{source_port}__{target}_{target_port}", "type": "default",
                "source": source, "sourceHandle": source_port, "target": target, "targetHandle": target_port}

    nodes = [node("x", "inPort", [], [port("dout_0")], 0)]
    edges = []
    previous = "x"
    for index, registers in enumerate(parameters["stages"]):
        id = f"stage_{index}"
        nodes.append(node(id, "delay", [port("din_0")], [port("dout_0")], (index + 1) * 180,
                          [{"id": "delay", "name": "Registers", "description": "Stage register count", "value": registers},
                           {"id": "initialValue", "name": "Reset value", "description": "", "value": 0}]))
        edges.append(edge(previous, id))
        previous = id
    output_x = (len(parameters["stages"]) + 1) * 180
    if parameters["splitOutput"]:
        nodes.append(node("split", "complexToRealImag", [port("din_0")],
                          [port("dout_0", False), port("dout_1", False)], output_x))
        edges.append(edge(previous, "split"))
        for index, name in enumerate(("y_re", "y_im")):
            nodes.append(node(name, "outPort", [port("din_0", False)], [], output_x + 180, y=index * 100))
            edges.append(edge("split", name, f"dout_{index}"))
    else:
        nodes.append(node("y", "outPort", [port("din_0")], [], output_x))
        edges.append(edge(previous, "y"))
    return {"format": "flow-ir", "formatVersion": 2, "id": "module", "name": "complex_pipeline",
            "description": "Generated inspectable complex pipeline", "icon": "z^n", "params": [],
            "combinatorial": sum(parameters["stages"]) == 0, "parallelization": 1, "hdl": "",
            "graph": {"nodes": nodes, "edges": edges}}


def _pipeline_constraints(parameters):
    if parameters["fractionBits"] >= parameters["width"] or sum(parameters["stages"]) > 32:
        raise ValueError("Require fractionBits < width and sum(stages) <= 32")


@dataclass(frozen=True)
class GeneratorDefinition:
    name: str
    description: str
    parameters: dict
    constraints: tuple[str, ...]
    validate: Callable[[dict], None]
    build: Callable[[dict], dict]
    summarize: Callable[[dict, dict], dict]
    # Stable boundary node IDs, independent of the outer port names.
    resizable: tuple[str, ...] = ()
    latency_label: str = 'Data delay'
    latency_unit: str = 'clocks'
    show_details: bool = False


# Each trusted generator owns its parameter contract, constraints, builder and summary.
# Never load builders by a path or executable supplied by a project.
GENERATORS = {(GENERATOR_ID, GENERATOR_VERSION): GeneratorDefinition(
    name="Complex pipeline",
    description="Inspectable per-stage complex delay pipeline; optional real/imaginary outputs",
    parameters=PARAMETERS,
    constraints=("fractionBits < width", "sum(stages) <= 32"),
    validate=_pipeline_constraints,
    build=_pipeline,
    summarize=lambda parameters, candidate: {
        "latency": sum(parameters["stages"]), "initiationInterval": 1,
        "nodeCount": len(candidate["graph"]["nodes"]),
        "outputMode": "split" if parameters["splitOutput"] else "complex",
    },
)}

GENERATORS[("flow.nco_address", "1.0.0")] = GeneratorDefinition(
    name="NCO address stage", description="Inspectable quarter-wave address/sign decoder (not a complete NCO)",
    parameters={
        "phaseWidth":{"type":"integer","minimum":4,"maximum":128,"default":32},
        "addressBits":{"type":"integer","minimum":4,"maximum":16,"default":10},
        "registers":{"type":"integer","minimum":0,"maximum":8,"default":1},
    },
    constraints=("addressBits <= phaseWidth",), validate=validate_address_parameters,
    build=build_address_graph,
    summarize=lambda parameters, candidate: {"latency":parameters["registers"],"initiationInterval":1,
        "nodeCount":len(candidate["graph"]["nodes"]),"quarterWaveDepth":(1 << (parameters["addressBits"]-2))+1},
)


GENERATORS[("flow.phase_to_complex", "1.0.0")] = GeneratorDefinition(
    name="Phase to complex", description="Inspectable quarter-wave ROM and sign reconstruction; phase input, no accumulator",
    parameters={
        "phaseWidth":{"type":"integer","minimum":4,"maximum":128,"default":32},
        "addressBits":{"type":"integer","minimum":4,"maximum":12,"default":8},
        "amplitudeWidth":{"type":"integer","minimum":2,"maximum":24,"default":16},
        "addressRegisters":{"type":"integer","minimum":0,"maximum":8,"default":1},
        "outputRegisters":{"type":"integer","minimum":0,"maximum":8,"default":0},
        "splitOutput":{"type":"boolean","default":False},
    }, constraints=("addressBits <= phaseWidth",), validate=validate_address_parameters,
    build=build_phase_to_complex_graph,
    summarize=lambda parameters,candidate: {"latency":parameters["addressRegisters"]+1+parameters["outputRegisters"],
        "initiationInterval":1,"nodeCount":len(candidate["graph"]["nodes"]),
        "romReadLatency":1,"quarterWaveDepth":(1 << (parameters["addressBits"]-2))+1,"romCopies":2},
)


GENERATORS[("flow.nco", "1.0.0")] = GeneratorDefinition(
    name="Complex NCO", description="Free-running wrapping phase accumulator and inspectable quarter-wave converter",
    parameters=deepcopy(GENERATORS[("flow.phase_to_complex", "1.0.0")].parameters),
    constraints=("addressBits <= phaseWidth",), validate=validate_address_parameters,
    build=build_nco_graph, latency_label="Tuning to output",
    summarize=lambda parameters,candidate: {
        "latency":parameters["addressRegisters"]+2+parameters["outputRegisters"],
        "phaseToOutputLatency":parameters["addressRegisters"]+1+parameters["outputRegisters"],
        "initiationInterval":1,"nodeCount":len(candidate["graph"]["nodes"]),
        "quarterWaveDepth":(1 << (parameters["addressBits"]-2))+1,"romCopies":2,
        "clockEnable":False,"phaseConvention":"convert pre-edge phase, then accumulate tuning word",
    },
)


GENERATORS[("flow.nco", "2.0.0")] = GeneratorDefinition(
    name="Controllable complex NCO",
    description="Tuning word, dynamic phase offset and synchronous local reset; inspectable pipeline flush",
    parameters=deepcopy(GENERATORS[("flow.nco", "1.0.0")].parameters),
    constraints=("addressBits <= phaseWidth",), validate=validate_address_parameters,
    build=build_controlled_nco_graph, latency_label="Tuning to output",
    summarize=lambda p,c: {**GENERATORS[("flow.nco", "1.0.0")].summarize(p,c),
        "localReset":True,"phaseOffset":True,"resetOutput":"zero until phase pipeline refills",
        "phaseConvention":"convert pre-edge phase plus current offset modulo 2^phaseWidth, then accumulate"},
)


GENERATORS[('flow.fir','1.0.0')] = GeneratorDefinition(
    name='FIR filter', description='Inspectable real/complex fixed-point FIR with symmetric pre-adders and balanced pipeline',
    parameters={
        'coefficients':{'type':'string','maxLength':8192,'default':'0.25,0.5,0.25'},
        'coefficientWidth':{'type':'integer','minimum':2,'maximum':32,'default':18},
        'coefficientFractionBits':{'type':'integer','minimum':0,'maximum':31,'default':16},
        'width':{'type':'integer','minimum':2,'maximum':128,'default':16},
        'fractionBits':{'type':'integer','minimum':0,'maximum':127,'default':15},
        'complexInput':{'type':'boolean','default':True},
        'outputWidth':{'type':'integer','minimum':2,'maximum':128,'default':16},
        'outputFractionBits':{'type':'integer','minimum':0,'maximum':127,'default':15},
        'preAddRegisters':{'type':'integer','minimum':0,'maximum':4,'default':0},
        'productRegisters':{'type':'integer','minimum':0,'maximum':4,'default':0},
        'sumRegisters':{'type':'integer','minimum':0,'maximum':4,'default':0},
        'outputRegisters':{'type':'integer','minimum':1,'maximum':4,'default':1},
        'rounding':{'type':'enum','allowed':['floor','toward_zero','half_up','nearest_even'],'default':'nearest_even'},
        'overflow':{'type':'enum','allowed':['wrap','saturate'],'default':'saturate'},
    }, constraints=('2–64 coefficients; nearest-even coefficient quantization','Fraction bits must be less than word width',
                    'Global synchronous reset; no local enable/reset ports in this version'),
    validate=validate_fir_parameters, build=build_fir_graph, summarize=fir_summary, show_details=True)

for counter_mode in ('stop', 'rollover'):
    GENERATORS[(f'flow.{counter_mode}_counter', '1.0.0')] = GeneratorDefinition(
        name=counter_mode.capitalize() + ' counter',
        description='Unsigned count with enable and synchronous reset.',
        parameters={
            'width': {'type': 'integer', 'minimum': 1, 'maximum': 64, 'default': 2},
            'terminalCount': {'type': 'integer', 'minimum': -1, 'maximum': 2**53-1, 'default': -1},
        },
        constraints=('Set terminalCount to -1 for the maximum value of the selected width',),
        validate=validate_counter, build=partial(build_counter, rollover=counter_mode == 'rollover'),
        summarize=counter_summary, resizable=('count',))

GENERATORS[('flow.boxcar','1.0.0')] = GeneratorDefinition(
    name='Boxcar moving sum', description='Exact recursive moving sum: delay, subtractor and one registered accumulator',
    parameters={
        'width':{'type':'integer','minimum':1,'maximum':64,'default':16},
        'length':{'type':'integer','minimum':2,'maximum':1024,'default':8},
        'signed':{'type':'boolean','default':False},
    }, constraints=('Output has ceil(log2(length)) guard bits and never wraps','Window state starts at zero; global synchronous reset only'),
    validate=validate_boxcar_parameters, build=build_boxcar_graph, summarize=boxcar_summary, resizable=('x', 'y'))

GENERATORS[('flow.cic_decimator','1.0.0')] = GeneratorDefinition(
    name='CIC decimator', description='N-stage CIC decimator for power-of-two rates: integrators, strobe counter and clock-enabled combs',
    parameters={
        'width':{'type':'integer','minimum':2,'maximum':32,'default':16},
        'stages':{'type':'integer','minimum':1,'maximum':8,'default':4},
        'rateLog2':{'type':'integer','minimum':1,'maximum':10,'default':3},
    }, constraints=('Decimation is 2**rateLog2','Full-precision output of width + stages*rateLog2 bits; apply Quantize to scale','Global synchronous reset only'),
    validate=validate_cic_parameters, build=build_cic_decimator_graph, summarize=cic_summary)

GENERATORS[('flow.cordic_rotator','1.0.0')] = GeneratorDefinition(
    name='CORDIC rotator', description='Pipelined rotation-mode CORDIC with quadrant fold, registered iterations and K/2 gain',
    parameters={
        'width':{'type':'integer','minimum':2,'maximum':32,'default':16},
        'angleWidth':{'type':'integer','minimum':4,'maximum':32,'default':24},
        'stages':{'type':'integer','minimum':1,'maximum':24,'default':20},
    }, constraints=('angle input: 2**(angleWidth-1) is pi radians','Output gain is K/2 (about 0.8234)','stages <= angleWidth - 1','Latency is stages + 1'),
    validate=validate_cordic_parameters, build=build_cordic_rotator_graph, summarize=cordic_summary)

GENERATORS[('flow.iir_average','1.0.0')] = GeneratorDefinition(
    name='IIR averager', description='Single-pole exponential average with a power-of-two coefficient and extra fraction bits',
    parameters={
        'width':{'type':'integer','minimum':1,'maximum':64,'default':15},
        'outputWidth':{'type':'integer','minimum':2,'maximum':65,'default':16},
        'lgAlpha':{'type':'integer','minimum':0,'maximum':32,'default':4},
    }, constraints=('Signed input','alpha = 2**-lgAlpha; the output keeps outputWidth - width fraction bits','Update uses an arithmetic (floor) shift','State starts at zero; global synchronous reset only'),
    validate=validate_iir_average_parameters, build=build_iir_average_graph, summarize=iir_average_summary)

GENERATORS[('flow.halfband','1.0.0')] = GeneratorDefinition(
    name='Halfband FIR', description='Kaiser-windowed halfband FIR: centre tap 0.5, alternate taps exactly zero, built on the verified FIR graph',
    parameters={
        'taps':{'type':'integer','minimum':7,'maximum':63,'default':31},
        'stopbandDb':{'type':'integer','minimum':10,'maximum':140,'default':70},
        'coefficientWidth':{'type':'integer','minimum':4,'maximum':32,'default':18},
        'width':{'type':'integer','minimum':2,'maximum':128,'default':16},
        'fractionBits':{'type':'integer','minimum':0,'maximum':127,'default':15},
        'complexInput':{'type':'boolean','default':True},
        'preAddRegisters':{'type':'integer','minimum':0,'maximum':4,'default':0},
        'productRegisters':{'type':'integer','minimum':0,'maximum':4,'default':0},
        'sumRegisters':{'type':'integer','minimum':0,'maximum':4,'default':0},
        'outputRegisters':{'type':'integer','minimum':1,'maximum':4,'default':1},
        'rounding':{'type':'enum','allowed':['floor','toward_zero','half_up','nearest_even'],'default':'nearest_even'},
        'overflow':{'type':'enum','allowed':['wrap','saturate'],'default':'saturate'},
    }, constraints=('taps must be 4k + 3 (7 to 63, the FIR block limit)','Output format equals input format','Zero taps still instantiate zero multipliers in this version; no decimation yet'),
    validate=validate_halfband_parameters, build=build_halfband_graph, summarize=halfband_summary)

GENERATORS[('flow.lfsr_scrambler','1.0.0')] = GeneratorDefinition(
    name='LFSR scrambler', description='Frame-synchronous additive scrambler; defaults are the DVB-S2 baseband scrambler (x^15 + x^14 + 1)',
    parameters={
        'lfsrWidth':{'type':'integer','minimum':2,'maximum':32,'default':15},
        'tapA':{'type':'integer','minimum':0,'maximum':31,'default':13},
        'tapB':{'type':'integer','minimum':0,'maximum':31,'default':14},
        'init':{'type':'integer','minimum':1,'maximum':4294967295,'default':169},
        'dataWidth':{'type':'integer','minimum':1,'maximum':32,'default':8},
    }, constraints=('State advances dataWidth steps per valid word, MSB first','State reloads init after a word with last high','Latency 1; valid gates all state; no backpressure'),
    validate=validate_lfsr_scrambler_parameters, build=build_lfsr_scrambler_graph, summarize=lfsr_scrambler_summary)

GENERATORS[('flow.dds_synthesizer','1.0.0')] = GeneratorDefinition(
    name='DDS synthesizer', description='Phase-accumulator DDS with a quarter-wave sine ROM and quadrant reflection',
    parameters={
        'ftwWidth':{'type':'integer','minimum':4,'maximum':64,'default':32},
        'phaseWidth':{'type':'integer','minimum':4,'maximum':16,'default':14},
        'amplitudeWidth':{'type':'integer','minimum':3,'maximum':18,'default':12},
    }, constraints=('phaseWidth <= ftwWidth','ROM holds 2**(phaseWidth-2) words','Latency 3 from phase register to amplitude'),
    validate=validate_dds_parameters, build=build_dds_synthesizer_graph, summarize=dds_summary)

GENERATORS[('flow.waveform_generator','1.0.0')] = GeneratorDefinition(
    name='NCO waveform generator', description='Enabled phase accumulator with sine, cosine, square and sawtooth outputs',
    parameters={
        'accumulatorWidth':{'type':'integer','minimum':4,'maximum':48,'default':32},
        'tableBits':{'type':'integer','minimum':3,'maximum':14,'default':12},
        'amplitudeWidth':{'type':'integer','minimum':3,'maximum':18,'default':12},
    }, constraints=('tableBits <= accumulatorWidth','Two ROMs of 2**tableBits words','Outputs advance on the enable; latency 1'),
    validate=validate_waveform_parameters, build=build_waveform_generator_graph, summarize=waveform_summary)

GENERATORS[('flow.quadrature_oscillator','1.0.0')] = GeneratorDefinition(
    name='Quadrature oscillator', description='Recursive sine/cosine oscillator with zero-crossing resynchronization of the cosine',
    parameters={
        'amplitudeBits':{'type':'integer','minimum':4,'maximum':32,'default':16},
        'amplitudeValue':{'type':'integer','minimum':1,'maximum':2147483647,'default':30000},
        'samplesPerCycle':{'type':'integer','minimum':4,'maximum':100000,'default':100},
    }, constraints=('amplitudeValue below full scale; there is no saturation','cos(2*pi/samplesPerCycle) must round below full scale','Starts at sin = 0, cos = amplitudeValue'),
    validate=validate_quadrature_parameters, build=build_quadrature_oscillator_graph, summarize=quadrature_summary)

GENERATORS[('flow.fir_parallel','1.0.0')] = GeneratorDefinition(
    name='Programmable parallel FIR', description='Parallel FIR with coefficient input ports, clock-enabled registers and a lossless pipelined adder tree',
    parameters={
        'order':{'type':'integer','minimum':1,'maximum':63,'default':3},
        'coefficientBits':{'type':'integer','minimum':2,'maximum':32,'default':12},
        'dataBits':{'type':'integer','minimum':2,'maximum':32,'default':8},
        'signed':{'type':'boolean','default':False},
    }, constraints=('order + 1 taps; coefficients are runtime inputs k0..kN','Output is lossless: coefficientBits + dataBits + ceil(log2(taps)) bits','Output is the exact convolution delayed ceil(log2(taps)) clocks (the core\'s sum-of-products latency); valid_out is the enable delayed by the same amount'),
    validate=validate_parallel_fir_parameters, build=build_parallel_fir_graph, summarize=parallel_fir_summary)

GENERATORS[('flow.lowpass_iir','1.0.0')] = GeneratorDefinition(
    name='Time-multiplexed low-pass IIR', description='Eight-phase shared-multiplier low-pass IIR with a built-in coefficient calculator',
    parameters={'debugProbes':{'type':'boolean','default':False}},
    constraints=('Ports di (16 bit), ef (coefficient strobe), freq (12 bit); output y updates every 8th clock','Fixed word widths; arithmetic wraps like the reference',),
    validate=validate_lowpass_iir_parameters, build=build_lowpass_iir_graph, summarize=lowpass_iir_summary)

GENERATORS[('flow.fir_serial','1.0.0')] = GeneratorDefinition(
    name='Serial / N-serial FIR', description='FIR that reuses one multiplier (serial) or a few (N-serial) over several clocks, with coefficient input ports',
    parameters={
        'order':{'type':'integer','minimum':1,'maximum':63,'default':7},
        'coefficientBits':{'type':'integer','minimum':2,'maximum':32,'default':8},
        'dataBits':{'type':'integer','minimum':2,'maximum':32,'default':8},
        'multipliers':{'type':'integer','minimum':1,'maximum':32,'default':1},
    }, constraints=('multipliers = 1 is fully serial; otherwise it divides order + 1 and is smaller than it','Hold data_in for (order + 1) / multipliers clocks after each enable pulse','Unsigned, lossless output'),
    validate=validate_serial_fir_parameters, build=build_serial_fir_graph, summarize=serial_fir_summary)

GENERATORS[('flow.divider','1.0.0')] = GeneratorDefinition(
    name='Divider', description='Unsigned restoring or non-restoring digit-recurrence divider, one step per dividend bit',
    parameters={
        'dividendBits':{'type':'integer','minimum':1,'maximum':32,'default':8},
        'divisorBits':{'type':'integer','minimum':1,'maximum':32,'default':8},
        'algorithm':{'type':'enum','allowed':['restoring','non_restoring'],'default':'restoring'},
        'pipelined':{'type':'boolean','default':False},
    }, constraints=('Quotient has dividendBits bits, remainder divisorBits bits','Pipelined: a register between iterations, latency = dividendBits - 1','Divide by zero is defined by the model in the tests'),
    validate=validate_divider_parameters, build=build_divider_graph, summarize=divider_summary)

GENERATORS[('flow.sqrt','1.0.0')] = GeneratorDefinition(
    name='Square root', description='Integer square root by restoring digit recurrence, two input bits per iteration',
    parameters={
        'inputBits':{'type':'integer','minimum':2,'maximum':64,'default':16},
        'pipelined':{'type':'boolean','default':False},
    }, constraints=('inputBits must be even','root = floor(sqrt(x)); remainder = x - root**2'),
    validate=validate_sqrt_parameters, build=build_sqrt_graph, summarize=sqrt_summary)

GENERATORS[('flow.fft','1.0.0')] = GeneratorDefinition(
    name='Streaming FFT', description='Radix-2 single-path delay-feedback FFT, 4 to 4096 points, one complex sample per clock',
    parameters={
        'splitOutput':{'type':'boolean','default':True},
        'pipelined':{'type':'boolean','default':False},
        'points':{'type':'integer','minimum':4,'maximum':4096,'default':64},
        'dataBits':{'type':'integer','minimum':4,'maximum':32,'default':16},
        'twiddleBits':{'type':'integer','minimum':4,'maximum':24,'default':18},
        'scaling':{'type':'enum','allowed':['half','none'],'default':'half'},
        'rounding':{'type':'enum','allowed':['floor','half_up'],'default':'half_up'},
        'outputOrder':{'type':'enum','allowed':['bit_reversed','natural'],'default':'natural'},
        'inverse':{'type':'boolean','default':False},
        'ramDelayThreshold':{'type':'integer','minimum':2,'maximum':4096,'default':32},
    }, constraints=('points is a power of two','half: every stage divides by two, output = FFT / N; none: one extra bit per stage, exact apart from twiddle rounding','natural order needs a 2N-word reorder RAM and one extra frame of latency','valid, index and enable semantics are described in the module docstring'),
    validate=validate_fft_parameters, build=build_fft_graph, summarize=fft_summary, latency_unit='enabled clocks')

GENERATORS[('flow.lms','1.0.0')] = GeneratorDefinition(
    name='LMS adaptive filter', description='Transversal LMS filter, real or complex: y = w.x, e = d - y, w += mu e conj(x), mu = 2^-muShift; nlms normalizes by eps + energy',
    parameters={
        'splitOutput':{'type':'boolean','default':True},
        'pipelined':{'type':'boolean','default':False},
        'taps':{'type':'integer','minimum':2,'maximum':64,'default':8},
        'dataBits':{'type':'integer','minimum':4,'maximum':32,'default':16},
        'dataFraction':{'type':'integer','minimum':-1,'maximum':31,'default':-1},
        'weightBits':{'type':'integer','minimum':4,'maximum':40,'default':24},
        'weightFraction':{'type':'integer','minimum':-1,'maximum':38,'default':-1},
        'muShift':{'type':'integer','minimum':0,'maximum':24,'default':6},
        'variant':{'type':'enum','allowed':['lms','sign_error','sign_data','sign_sign','nlms'],'default':'lms'},
        'complex':{'type':'boolean','default':False},
        'epsilonBits':{'type':'integer','minimum':0,'maximum':60,'default':16},
        'normPrecision':{'type':'integer','minimum':4,'maximum':24,'default':10},
        'rounding':{'type':'enum','allowed':['floor','half_up'],'default':'half_up'},
        'initialWeights':{'type':'string','maxLength':4096,'default':''},
        'exposeWeights':{'type':'boolean','default':True},
    }, constraints=('dataFraction/weightFraction of -1 mean dataBits-1 and weightBits-2 (weights in [-2, 2))','sgn(0) is +1','Weights saturate rather than wrap','sign_sign needs muShift <= weight fraction','complex supports lms and nlms; initialWeights for complex are re:im pairs, e.g. 100:-20,0:5','nlms step = mu e x / (2^epsilonBits + sum |x|^2) by one long division per sample'),
    validate=validate_lms_parameters, build=build_lms_graph, summarize=lms_summary, latency_unit='enabled clocks')

GENERATORS[('flow.booth_multiplier','1.0.0')] = GeneratorDefinition(
    name='Booth multiplier', description='Radix-4 modified Booth multiplier: half the partial products of shift-and-add',
    parameters={
        'pipelined':{'type':'boolean','default':False},
        'multiplierBits':{'type':'integer','minimum':2,'maximum':32,'default':8},
        'multiplicandBits':{'type':'integer','minimum':2,'maximum':32,'default':8},
        'signed':{'type':'boolean','default':True},
    }, constraints=('Output has multiplierBits + multiplicandBits bits and is exact','Optional registers after partial products and each adder level'),
    validate=validate_booth_parameters, build=build_booth_graph, summarize=booth_summary)

GENERATORS[('flow.csd_multiplier','1.0.0')] = GeneratorDefinition(
    name='Constant multiplier (CSD)', description='Multiply by a fixed constant with shifts and adds from its canonical signed digits',
    parameters={
        'pipelined':{'type':'boolean','default':False},
        'constant':{'type':'integer','minimum':-1073741824,'maximum':1073741824,'default':45},
        'dataBits':{'type':'integer','minimum':2,'maximum':32,'default':8},
    }, constraints=('Signed input; exact output of dataBits + bits(constant) + 1 bits','Adders = non-zero CSD digits - 1'),
    validate=validate_csd_parameters, build=build_csd_multiplier_graph, summarize=csd_summary)

GENERATORS[('flow.carry_save_adder','1.0.0')] = GeneratorDefinition(
    name='Carry-save adder', description='3:2 compressor tree reducing several unsigned words to a sum word and a carry word',
    parameters={
        'pipelined':{'type':'boolean','default':False},
        'operands':{'type':'integer','minimum':3,'maximum':16,'default':4},
        'width':{'type':'integer','minimum':1,'maximum':32,'default':8},
    }, constraints=('sum_word + carry_word equals the total of all operands','total finishes with one carry-propagate adder'),
    validate=validate_csa_parameters, build=build_carry_save_graph, summarize=csa_summary)

GENERATORS[('flow.ripple_carry_adder','1.0.0')] = GeneratorDefinition(
    name='Ripple-carry adder', description='Gate-level ripple-carry adder built from XOR/AND/OR blocks, one full adder per bit',
    parameters={
        'pipelined':{'type':'boolean','default':False},
        'width':{'type':'integer','minimum':1,'maximum':32,'default':8}},
    constraints=('Unsigned; carry_in and carry_out are one bit',),
    validate=validate_ripple_parameters, build=build_ripple_adder_graph, summarize=ripple_summary)

GENERATORS[('flow.number_code','1.0.0')] = GeneratorDefinition(
    name='Number-code converter', description='Gray, sign-magnitude, one\'s/two\'s complement, BCD and the book\'s 2421 and decimal Gray codes',
    parameters={
        'pipelined':{'type':'boolean','default':False},
        'mode':{'type':'enum','allowed':CODE_MODES,'default':'binary_to_gray'},
        'width':{'type':'integer','minimum':2,'maximum':32,'default':8},
    }, constraints=('Operates on raw bit patterns','twos_to_sign_magnitude maps the most negative value to the pattern for "-0"; ones_to_twos/twos_to_ones wrap at that value','digit_to_* modes take a 4-bit decimal digit'),
    validate=validate_code_parameters, build=build_code_convert_graph, summarize=code_summary)

GENERATORS[('flow.fir_distributed','1.0.0')] = GeneratorDefinition(
    name='Distributed-arithmetic FIR', description='Multiplier-free FIR: ROM lookups of coefficient sums addressed by one bit of every tap',
    parameters={
        'coefficients':{'type':'string','maxLength':512,'default':'3,-5,7,11'},
        'dataBits':{'type':'integer','minimum':2,'maximum':24,'default':8},
    }, constraints=('2 to 10 integer coefficients','ROM words = dataBits x 2**taps','Latency 2: input register and ROM register'),
    validate=validate_da_parameters, build=build_da_fir_graph, summarize=da_summary)

GENERATORS[('flow.reciprocal','1.0.0')] = GeneratorDefinition(
    name='Reciprocal (table + Newton-Raphson)', description='1/b for b in [1, 2): a ROM seed refined by x <- x(2 - b x), precision doubling each iteration',
    parameters={
        'pipelined':{'type':'boolean','default':False},
        'inputBits':{'type':'integer','minimum':4,'maximum':24,'default':12},
        'tableBits':{'type':'integer','minimum':2,'maximum':10,'default':6},
        'guardBits':{'type':'integer','minimum':0,'maximum':4,'default':2},
        'iterations':{'type':'integer','minimum':0,'maximum':4,'default':1},
        'outputFraction':{'type':'integer','minimum':4,'maximum':30,'default':14},
        'rounding':{'type':'enum','allowed':['floor','half_up'],'default':'half_up'},
    }, constraints=('b is unsigned with inputBits-1 fraction bits and must be normalized (top bit set)','Result is in (0.5, 1] with outputFraction fraction bits','Latency 1 (ROM read); the iterations are combinational'),
    validate=validate_reciprocal_parameters, build=build_reciprocal_graph, summarize=reciprocal_summary)

GENERATORS[('flow.cordic_unified','1.0.0')] = GeneratorDefinition(
    name='Unified CORDIC', description='Circular, linear and hyperbolic CORDIC in rotation or vectoring mode (sin/cos, atan, multiply, divide, sinh/cosh, sqrt)',
    parameters={
        'width':{'type':'integer','minimum':8,'maximum':40,'default':24},
        'angleBits':{'type':'integer','minimum':8,'maximum':40,'default':24},
        'angleFraction':{'type':'integer','minimum':4,'maximum':38,'default':20},
        'stages':{'type':'integer','minimum':2,'maximum':32,'default':20},
        'configuration':{'type':'enum','allowed':['circular','linear','hyperbolic'],'default':'circular'},
        'mode':{'type':'enum','allowed':['rotation','vectoring'],'default':'rotation'},
        'pipelined':{'type':'boolean','default':False},
    }, constraints=('x, y are raw signed integers; z is an angle (radians) or a number with angleFraction fraction bits','Outputs include the configuration gain; words wrap (leave headroom)','Hyperbolic repeats iterations 4, 13, 40'),
    validate=validate_cordic_unified_parameters, build=build_cordic_unified_graph, summarize=cordic_unified_summary)


def expand_library(request):
    if not isinstance(request, dict) or set(request) - {"generatorId", "generatorVersion", "parameters"}:
        raise ValueError("Expected generatorId, generatorVersion and parameters only")
    id, version = request.get("generatorId"), request.get("generatorVersion")
    if not isinstance(id, str) or not isinstance(version, str) or (id, version) not in GENERATORS:
        raise ValueError("Unknown generator or unsupported pinned version")
    definition = GENERATORS[id, version]
    supplied = request.get("parameters", {})
    if not isinstance(supplied, dict) or set(supplied) - set(definition.parameters):
        raise ValueError("Unknown generator parameters")
    parameters = {name: deepcopy(supplied.get(name, spec["default"])) for name, spec in definition.parameters.items()}
    for name, value in parameters.items():
        _check(value, definition.parameters[name], name)
    definition.validate(parameters)
    candidate, diagnostics = normalize_and_validate_ir(definition.build(parameters))
    provenance = {"id": id, "version": version, "parameters": parameters}
    if id in {"flow.fft", "flow.lms", "flow.reciprocal",
              "flow.booth_multiplier", "flow.csd_multiplier", "flow.carry_save_adder", "flow.ripple_carry_adder",
              "flow.number_code"}:
        # The default interface predates this option. Keep its pinned revision.
        provenance["parameters"] = {k:v for k,v in parameters.items() if not (k == "splitOutput" and v)
                                    and not (k == "pipelined" and not v)}
    content = json.dumps({"generator": provenance, "graph": candidate["graph"]}, sort_keys=True,
                         separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode()
    candidate["libraryLink"] = {"formatVersion": 1, "libraryId": id, "state": "linked",
                                "revision": "sha256:" + hashlib.sha256(content).hexdigest(), "generator": provenance}
    summary = definition.summarize(parameters, candidate)
    # Display metadata is derived from the snapshot and does not change its revision.
    latency = summary.get("latency", summary.get("latencyToFirstOutput"))
    if type(latency) is int:
        candidate["graph"]["dataLatency"] = latency
    return {"success": True, "module": candidate, "diagnostics": diagnostics, "summary": summary}
