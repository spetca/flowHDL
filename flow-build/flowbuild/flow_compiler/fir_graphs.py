"""Inspectable FIR circuits built only from ordinary graph primitives."""
from math import ceil, log2
from flow_compiler.fir_configuration import resolve_fir_coefficients


def fir_coefficients(p):
    return resolve_fir_coefficients([{'id':k,'value':p[k]} for k in
        ('coefficients','coefficientWidth','coefficientFractionBits')])


def validate_fir_parameters(p):
    fir_coefficients(p)
    if p['fractionBits'] >= p['width'] or p['outputFractionBits'] >= p['outputWidth']:
        raise ValueError('FIR fractional bits must be less than the associated word width')


def fir_summary(p, candidate):
    coeff, _, symmetric = fir_coefficients(p)
    terms = (len(coeff)+1)//2 if symmetric else len(coeff)
    levels = ceil(log2(terms)) if terms > 1 else 0
    return {'latency':p['preAddRegisters']+p['productRegisters']+levels*p['sumRegisters']+p['outputRegisters'],
            'initiationInterval':1,'tapCount':len(coeff),'symmetric':symmetric,
            'quantizedCoefficientIntegers':[str(c) for c in coeff],
            'multiplierNodes':terms*(2 if p['complexInput'] else 1),
            'sumLevels':levels,'nodeCount':len(candidate['graph']['nodes']),
            'rounding':p['rounding'],'overflow':p['overflow']}


def build_fir_graph(p):
    coeff, cf, symmetric = fir_coefficients(p)
    nodes, edges = [], []
    def fmt(w, f, complex=False, signed=True):
        return {'widthValue':w,'fractionBits':f,'dataType':'complex' if complex else ('fixed' if f else 'int'),
                'signed':signed,'parallelization':1,'minWidth':1,'maxWidth':512}
    def port(id, shape): return {'id':id,'name':id,**shape}
    def node(id, kind, sources, shape, x, y, params=None, output_handle='dout_0'):
        ins=[port(f'din_{i}',source[2]) for i,source in enumerate(sources)]
        outs=[] if shape is None else [port(output_handle,shape)]
        if kind=='quantize': outs.append(port('overflow',fmt(1,0,signed=False)))
        nodes.append({'id':id,'type':'defaultNode','position':{'x':x,'y':y},'data':{
            'id':kind,'name':id,'type':'defaultNode','description':'Generated FIR stage','icon':kind,
            'inputPorts':ins,'outputPorts':outs,'params':[{'id':k,'name':k,'value':v} for k,v in (params or {}).items()]}})
        for i,source in enumerate(sources):
            edges.append({'id':f'{source[0]}_{source[1]}__{id}_{i}','type':'default','source':source[0],
                          'sourceHandle':source[1],'target':id,'targetHandle':f'din_{i}'})
        return (id,output_handle,shape)
    def delay(id, source, count, x, y):
        return node(id,'delay',[source],source[2],x,y,{'delay':count,'initialValue':0}) if count else source
    def add(id,a,b,x,y):
        return node(id,'adder',[a,b],fmt(max(a[2]['widthValue'],b[2]['widthValue'])+1,a[2]['fractionBits']),x,y)
    data_fmt=fmt(p['width'],p['fractionBits'],p['complexInput'])
    x=node('x','inPort',[],data_fmt,0,0)
    taps=[x]
    for i in range(1,len(coeff)):
        taps.append(delay(f'history_{i}',taps[-1],1,240*i,0))
    components=[taps]
    if p['complexInput']:
        components=[[],[]]
        for i,tap in enumerate(taps):
            real=node(f'split_{i}','complexToRealImag',[tap],fmt(p['width'],p['fractionBits']),240*i,180)
            nodes[-1]['data']['outputPorts'].append(port('dout_1',real[2]))
            components[0].append(real)
            components[1].append((real[0],'dout_1',real[2]))
    term_count=(len(coeff)+1)//2 if symmetric else len(coeff)
    constants=[node(f'coefficient_{i}','constant',[],fmt(p['coefficientWidth'],cf),240*i,360,
                    {'value':coeff[i]}) for i in range(term_count)]
    results=[]
    for component, samples in enumerate(components):
        prefix='i' if component==0 else 'q'
        levels=ceil(log2(term_count)) if term_count>1 else 0
        base_y=540+component*(1100+levels*360)
        terms=[]
        for i in range(term_count):
            value=samples[i]
            if symmetric and i != len(samples)-1-i:
                value=add(f'{prefix}_pair_{i}',value,samples[-1-i],240*i,base_y)
            value=delay(f'{prefix}_pre_pipe_{i}',value,p['preAddRegisters'],240*i,base_y+180)
            product_fmt=fmt(value[2]['widthValue']+p['coefficientWidth'],p['fractionBits']+cf)
            value=node(f'{prefix}_product_{i}','multiplier',[value,constants[i]],product_fmt,240*i,base_y+360)
            terms.append(delay(f'{prefix}_product_pipe_{i}',value,p['productRegisters'],240*i,base_y+540))
        level=0
        while len(terms)>1:
            next_terms=[]
            for i in range(0,len(terms),2):
                value=terms[i]
                if i+1<len(terms): value=add(f'{prefix}_sum_{level}_{i//2}',value,terms[i+1],300*(i//2),base_y+720+level*360)
                value=delay(f'{prefix}_sum_pipe_{level}_{i//2}',value,p['sumRegisters'],300*(i//2),base_y+900+level*360)
                next_terms.append(value)
            terms=next_terms
            level+=1
        value=node(f'{prefix}_quantize','quantize',[terms[0]],fmt(p['outputWidth'],p['outputFractionBits']),
                   240*len(coeff)+300,base_y,{'rounding':p['rounding'],'overflow':p['overflow']})
        results.append(delay(f'{prefix}_output_pipe',value,p['outputRegisters'],240*len(coeff)+600,base_y))
    value=results[0]
    if p['complexInput']:
        value=node('combine','realImagToComplex',results,fmt(p['outputWidth'],p['outputFractionBits'],True),240*len(coeff)+900,700)
    node('y','outPort',[value],None,240*len(coeff)+1200,700)
    return {'format':'flow-ir','formatVersion':2,'id':'module','name':'fir_filter','description':'Configurable inspectable fixed-point FIR',
            'icon':'FIR','params':[],'combinatorial':False,'parallelization':1,'hdl':'','graph':{'nodes':nodes,'edges':edges}}
