// Use the same responsive diagram on the web and in the offline reference.
const esc = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;')
    .replaceAll('>','&gt;').replaceAll('"','&quot;');

const groups = {
    difi_core: [
        ['Control', /^loopback$/],
        ['TX · Packet settings', /^tx_(start|busy|invalid|packet_|information_|tsi|tsf|padding|stream_|seconds|fraction)/],
        ['TX · Samples and payload', /^tx_(body_|pairs|bits|i|q)/],
        ['TX · Packet stream', /^tx_/],
        ['RX · Packet stream', /^rx_(word|valid|last|ready|stream_id)$/],
        ['RX · Samples', /^(iq_ready|rx_(i_sample|q_sample|iq_))/],
        ['RX · Metadata', /^(meta_ready|rx_body_)/],
        ['RX · Status and context', /^rx_/],
    ],
    difi_axil: [
        ['AXI write', /^(aw|wdata|wstrb|wvalid|wready|bvalid|bready|bresp)/],
        ['AXI read', /^(ar|r)/],
        ['Packet stream', /.*/],
    ],
    difi_rx: [
        ['Packet stream', /^(stream_id|word)/],
        ['Samples', /^(iq_|i_sample|q_sample)/],
        ['Metadata', /^(meta_ready|body_)/],
        ['Status and context', /.*/],
    ],
    difi_framer: [
        ['Payload', /^body_/], ['Packet stream', /^word/], ['Packet settings', /.*/],
    ],
};

// These labels describe bundles in the overview, not additional HDL pins.
const overview = {
    difi_core: [
        ['Control', 'TX status'], ['TX settings', 'TX packet'], ['TX samples', 'RX samples'],
        ['TX payload', 'RX metadata'], ['RX packet', 'RX status'],
    ],
    difi_rx: [['Packet', 'Samples'], ['Stream ID', 'Metadata'], ['Ready', 'Status']],
    difi_axil: [['AXI write', 'Response'], ['AXI read', 'Read data'], ['Ready', 'Packet']],
    difi_framer: [['Settings', 'Status'], ['Payload', 'Packet'], ['Ready', 'Body ready']],
};

function port(p, side) {
    const type = p.caption ? '<span class="pin-type">'+esc(p.caption)+'</span>' : '';
    return '<span class="pin '+side+'">'+esc(p.name)+type+'</span>';
}

export function blockPicture({id,title,inputs,outputs,formula='',footer=''}) {
    const sections = groups[id] ?? [['', /.*/]];
    const bins = sections.map(()=>[[],[]]);
    for (const [side,ports] of [inputs,outputs].entries()) {
        for (const p of ports) {
            const i = sections.findIndex(([,pattern])=>pattern.test(p.name));
            if (i<0) throw Error('Missing interface group for '+id+'.'+p.name);
            bins[i][side].push(p);
        }
    }
    const rows = bins.map(([left,right],i)=>{
        const heading = sections[i][0];
        let result = heading ? '<span class="pin-group">'+esc(heading)+'</span>' : '';
        for (let j=0;j<Math.max(left.length,right.length);j++) {
            result += '<span class="pin-row">'+(left[j]?port(left[j],'pin-in'):'')+
                (right[j]?port(right[j],'pin-out'):'')+'</span>';
        }
        return result;
    }).join('');
    const wide = [...inputs,...outputs].some(p=>p.name.length>10);
    const diagram = '<span class="block-picture'+(wide?' wide':'')+'">'+
        '<span class="block-label">'+esc(title)+'</span>'+
        (formula?'<span class="block-formula">'+esc(formula)+'</span>':'')+
        rows+(footer?'<span class="block-timing">'+esc(footer)+'</span>':'')+'</span>';
    const summary = overview[id]?.map(([a,b])=>'<span class="pin-row">'+
        port({name:a},'pin-in')+port({name:b},'pin-out')+'</span>').join('');
    const preview = summary ? '<span class="block-picture"><span class="block-label">'+esc(title)+
        '</span>'+summary+'<span class="block-timing">View all '+(inputs.length+outputs.length)+' ports</span></span>' : diagram;
    const target='zoom-'+id;
    return '<button type="button" class="block-preview" popovertarget="'+target+
        '" aria-label="Expand '+esc(title)+' diagram">'+preview+
        '<span class="expand-mark" aria-hidden="true">↗</span></button>'+
        '<div class="block-zoom" popover id="'+target+'" role="dialog" aria-label="'+esc(title)+' diagram">'+
        '<button type="button" popovertarget="'+target+'" popovertargetaction="hide">Close</button>'+
        diagram+'</div>';
}
