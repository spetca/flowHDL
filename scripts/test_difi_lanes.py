"""Check both lanes and the actual wire image of Flow's DIFI hardware export."""
import io
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile

from export_axi import export

BENCH = r"""
module tb;
localparam STEADY=LONG_RUN, FRAMES=STEADY?130:10;
reg clk=0, pc=0, resetn=0;
always #5 clk=~clk;
always #3 pc=~pc;
wire packet_clk=ASYNC ? pc : clk;
wire ready,valid,last,ok,err,gap,bad,overflow,txerr,in_ready,pv,pr,pl;
wire [63:0] sample,packet;
wire [7:0] mask,keep;
wire [191:0] tag;
integer first_end=0;
integer src=0,i=0,dst=0,k=0,good=0,cycles=0,frame=0,idx=0,start=0;
function integer size(input integer n);
    if(STEADY) size=256;
    else case(n)
        0,1,2,3: size=256;
        4: size=1;
        5: size=3;
        6: size=1023;
        7: size=1024;
        default: size=17;
    endcase
endfunction
function [31:0] pair(input integer f,input integer n);
    pair=32'h80007fff ^ (f*32'h10012003) ^ (n*65537);
endfunction
function [31:0] swap(input [31:0] w);
    swap={w[7:0],w[15:8],w[23:16],w[31:24]};
endfunction
wire tail=i+2>=size(src);
wire [7:0] in_mask=i+1==size(src)?8'h0f:8'hff;
wire active=resetn && src<FRAMES;
wire stall=!STEADY && dst>=4 && (cycles%7<3 || cycles%19<8);
wire [63:0] stimulus={pair(src,i+1),pair(src,i)};
difi_duplex_axis dut(.aclk(clk),.aresetn(resetn), CLOCK_PORT
 .s_axis_iq_tvalid(active),.s_axis_iq_tready(in_ready),.s_axis_iq_tdata(stimulus),
 .s_axis_iq_tkeep(in_mask),.s_axis_iq_tlast(tail),.s_axis_iq_tuser({64'd789,src,96'd7}),
 .m_axis_packet_tdata(packet),.m_axis_packet_tkeep(keep),.m_axis_packet_tlast(pl),
 .m_axis_packet_tvalid(pv),.m_axis_packet_tready(pr),
 .s_axis_packet_tdata(packet),.s_axis_packet_tkeep(keep),.s_axis_packet_tlast(pl),
 .s_axis_packet_tvalid(pv),.s_axis_packet_tready(pr),.rx_stream_id(32'd7),
 .m_axis_iq_tdata(sample),.m_axis_iq_tkeep(mask),.m_axis_iq_tvalid(valid),
 .m_axis_iq_tready(!stall),.m_axis_iq_tlast(last),.m_axis_iq_tuser(tag),
 .m_axis_meta_tready(1'b1),.rx_packet_ok(ok),.rx_packet_error(err),
 .rx_sequence_gap(gap),.rx_keep_error(bad),.rx_overflow(overflow),.tx_error(txerr));

// A context precedes frame zero and each subsequent group of 128.
integer data_index=0;
wire context_frame=(frame==0 || frame==129);
task check_word(input [31:0] word);
    if(!context_frame) begin
        case(idx)
            0: if(word!==(32'h18600007+((data_index%16)<<16)+size(data_index))) $fatal(1,"header %h",word);
            1: if(word!==7) $fatal(1,"SID");
            2: if(word!==32'h6a621e) $fatal(1,"OUI");
            3,5: if(word!==0) $fatal(1,"class/fraction");
            4: if(word!==data_index) $fatal(1,"timestamp");
            6: if(word!==789) $fatal(1,"fraction");
            default: if(word!==pair(data_index,idx-7)) $fatal(1,"payload %d %d %h",frame,idx,word);
        endcase
    end
    idx=idx+1;
endtask
always @(posedge packet_clk) if(resetn && pv && pr) begin
    if(keep!==255 && !(pl && keep===15)) $fatal(1,"packet mask");
    check_word(swap(packet[31:0]));
    if(keep==255) check_word(swap(packet[63:32]));
    if(pl) begin
        if(idx!==(context_frame?27:size(data_index)+7)) $fatal(1,"length");
        if(!context_frame) data_index=data_index+1;
        frame=frame+1;
        idx=0;
    end
end

reg held=0;
reg [264:0] previous;
always @(posedge clk) if(resetn) begin
    cycles<=cycles+1;
    if(err||txerr||bad||overflow||gap) $fatal(1,"status %b",{err,txerr,bad,overflow,gap});
    if(active && in_ready) begin
        if(tail) begin src<=src+1; i<=0; end
        else i<=i+2;
    end
    if(held && (!valid || previous!=={tag,sample,mask,last})) $fatal(1,"stalled output changed");
    held<=valid && stall;
    previous<={tag,sample,mask,last};
    if(valid && !stall) begin
        if(sample[31:0]!==pair(dst,k) || tag[127:96]!==dst) $fatal(1,"low %d %d",dst,k);
        if(k+1<size(dst) && sample[63:32]!==pair(dst,k+1)) $fatal(1,"high %d %d",dst,k);
        if(mask!==(k+1==size(dst)?15:255) || last!==(k+2>=size(dst))) $fatal(1,"tail %d %d %h",dst,k,mask);
        if(last) begin
            if(dst>0 && dst<4) begin
                $display("256 pairs in %d clocks",cycles-start);
                if(cycles-start>160) $fatal(1,"throughput");
            end
            if(dst==0) first_end<=cycles;
            if(dst==128) begin
                $display("32768 pairs in %d clocks including context",cycles-first_end);
                if(cycles-first_end>20480) $fatal(1,"below 240 MSps at 150 MHz");
            end
            start<=cycles;
            dst<=dst+1;
            k<=0;
        end else k<=k+2;
    end
    if(ok) good<=good+1;
    if(good==FRAMES+(STEADY?2:1)) begin
        if(dst!=FRAMES || src!=FRAMES || data_index!=FRAMES) $fatal(1,"missing frame");
        $display("PASS dual, async=%d",ASYNC);
        $finish;
    end
    if(cycles>30000) $fatal(1,"timeout src=%d dst=%d frame=%d good=%d",src,dst,frame,good);
end
initial begin repeat(8) @(negedge clk); resetn=1; end
endmodule
"""


def run(cdc, steady=False):
    with tempfile.TemporaryDirectory() as work:
        with ZipFile(io.BytesIO(export("difi_duplex_axis", 64, cdc, 2))) as archive:
            archive.extractall(work)
        bench = BENCH.replace("LONG_RUN", str(int(steady))).replace("ASYNC", str(int(cdc))).replace("CLOCK_PORT", ".packet_aclk(pc)," if cdc else "")
        Path(work, "tb.sv").write_text(bench)
        rtl = list(Path(work, "rtl").glob("*.v"))
        subprocess.run(["iverilog", "-g2012", "-s", "tb", "-o", "sim", *rtl, "tb.sv"], cwd=work, check=True)
        subprocess.run(["vvp", "sim"], cwd=work, timeout=30, check=True)


if __name__ == "__main__":
    run(False)
    run(True)
    run(False, steady=True)
