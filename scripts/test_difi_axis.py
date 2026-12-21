"""Exercise the downloaded RTL with a real TX -> RX AXIS connection."""
import io
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile

from export_axi import PROFILES, export

BENCH = """
module tb;
localparam W = WIDTH;
reg clk=0, pc=0, resetn=0, valid=0, ready=0, aw=0,w=0,ar=0;
always #5 clk=~clk;
always #3 pc=~pc;
wire [W-1:0] packet;
wire [W/8-1:0] keep;
wire last,pv,pr,accept,v,l,ok,err,txerr,gap,bad,overflow,bvalid,rvalid;
wire [31:0] sample,rd;
wire [191:0] userbits;
wire [1:0] bresp,rresp;
integer i=0,k=0,good=0,cycles=0;
reg [7:0] addr=0;
function [31:0] pair(input integer n);
    pair = 32'h80007fff ^ (n*65537);
endfunction
difi_subsystem dut(.aclk(clk), .aresetn(resetn), PACKET_CLOCK
 .s_axis_iq_tdata(pair(i)),.s_axis_iq_tlast(i%6==5),.s_axis_iq_tuser({64'd789,32'd123,96'd0}),
 .s_axis_iq_tvalid(valid),.s_axis_iq_tready(accept),
 .m_axis_packet_tdata(packet),.m_axis_packet_tkeep(keep),.m_axis_packet_tlast(last),
 .m_axis_packet_tvalid(pv),.m_axis_packet_tready(pr),
 .s_axis_packet_tdata(packet),.s_axis_packet_tkeep(keep),.s_axis_packet_tlast(last),
 .s_axis_packet_tvalid(pv),.s_axis_packet_tready(pr),
 .m_axis_iq_tdata(sample),.m_axis_iq_tvalid(v),.m_axis_iq_tready(ready),
 .m_axis_iq_tlast(l),.m_axis_iq_tuser(userbits),.m_axis_meta_tready(1'b1),
 .s_axi_awvalid(aw),.s_axi_awaddr(8'd0),.s_axi_wvalid(w),.s_axi_wdata(32'hdeadbeef),
 .s_axi_wstrb(4'b0011),.s_axi_bready(1'b1),.s_axi_bvalid(bvalid),.s_axi_bresp(bresp),
 .s_axi_arvalid(ar),.s_axi_araddr(addr),.s_axi_rready(1'b1),.s_axi_rvalid(rvalid),
 .s_axi_rdata(rd),.s_axi_rresp(rresp),.rx_packet_ok(ok),.rx_packet_error(err),
 .rx_sequence_gap(gap),.rx_keep_error(bad),.rx_overflow(overflow),.tx_error(txerr));
always @(posedge clk) if(resetn) begin
    cycles<=cycles+1;
    ready<=cycles%3!=0;
    if(err||txerr||bad||overflow||gap) $fatal(1,"status %b", {err,txerr,bad,overflow,gap});
    if(ok) good<=good+1;
    if(v && ready) begin
        if(sample!==pair(k) || l!==(k%6==5) || userbits[31:0]!==32'hbeef ||
           userbits[191:96]!=={64'd789,32'd123}) $fatal(1,"sample %d %h %h %b",k,sample,userbits,l);
        k<=k+1;
    end
end
initial begin
    #50000; $fatal(1,"timeout %d %d %d",i,k,good);
end
initial begin
    repeat(10) @(negedge clk); resetn=1;
    repeat(10) @(negedge clk); w=1;
    @(negedge clk); w=0;
    repeat(3) @(negedge clk); aw=1;
    @(negedge clk); aw=0; wait(bvalid); if(bresp!==0) $fatal(1,"write");
    @(negedge clk); valid=1;
    while(i<12) begin
        @(posedge clk);
        if(accept) begin @(negedge clk); i=i+1; end
    end
    valid=0;
    wait(good==3); repeat(4) @(negedge clk);
    addr=32; ar=1; @(negedge clk); ar=0;
    wait(rvalid); if(rd!==3 || rresp!==0 || k!==12) $fatal(1,"counters");
    $display("PASS width %d", W); $finish;
end
endmodule
"""



# Four 256-pair frames exercise both banks twice. The fifth fills a bank exactly.
# Packet output is always ready so the measured interval is the TX service time.
STREAM = """
module tb;
reg clk=0,resetn=0;
always #1 clk=~clk;
wire ready,valid,last,error;
wire [31:0] packet;
wire [3:0] keep;
integer t=0,n=0,frame=0,idx=0,k=0,prev=0,last_end=0;
wire [31:0] seconds=100+(n>>8);
wire [31:0] word={packet[7:0],packet[15:8],packet[23:16],packet[31:24]};
difi_tx_axis dut(.aclk(clk),.aresetn(resetn),.s_axis_iq_tvalid(resetn && n<2048),
 .s_axis_iq_tready(ready),.s_axis_iq_tdata(n),.s_axis_iq_tlast(n<1024 ? n%256==255 : n==2047),
 .s_axis_iq_tuser({64'd0,seconds,96'd7}),.m_axis_packet_tready(1'b1),
 .m_axis_packet_tdata(packet),.m_axis_packet_tkeep(keep),.m_axis_packet_tvalid(valid),
 .m_axis_packet_tlast(last),.tx_error(error));
always @(posedge clk) begin
    t<=t+1;
    if(t==4) resetn<=1;
    if(t>6000 || error) $fatal(1,"timeout or TX error");
    if(resetn && ready && n<2048) begin
        if(n==256 && t-prev!=256) $fatal(1,"next bank blocked");
        if(n%256==0) prev<=t;
        n<=n+1;
    end
    if(valid && resetn) begin
        if(keep!==4'hf) $fatal(1,"partial word");
        if(frame>0) begin
            if(idx==4 && word!==99+frame) $fatal(1,"timestamp %d",frame);
            if(idx>=7) begin
                if(word!==k) $fatal(1,"pair %d got %h",k,word);
                k<=k+1;
            end
        end
        if(last) begin
            if(idx!=(frame==0 ? 26 : frame==5 ? 1030 : 262)) $fatal(1,"length");
            if(frame>=2 && frame<=4) begin
                $display("256 pairs in %d clocks",t-last_end);
                if(t-last_end>266) $fatal(1,"slow packet");
            end
            last_end<=t;
            if(frame==5) begin
                if(k!=2047) $fatal(1,"count");
                $finish;
            end
            frame<=frame+1;
            idx<=0;
        end else idx<=idx+1;
    end
end
endmodule
"""


def run(profile, width, cdc):
    with tempfile.TemporaryDirectory() as work:
        with ZipFile(io.BytesIO(export(profile, width, cdc))) as archive:
            assert "package.tcl" in archive.namelist()
            assert ("driver.py" in archive.namelist()) == (profile == "difi_subsystem")
            archive.extractall(work)
        rtl = list(Path(work, "rtl").glob("*.v"))
        if profile not in ("difi_subsystem", "difi_tx_axis"):
            subprocess.run(["iverilog", "-g2012", "-s", profile, "-tnull", *rtl], check=True)
            return
        clock = ".packet_aclk(pc)," if cdc else ""
        bench = BENCH.replace("WIDTH", str(width)).replace("PACKET_CLOCK", clock)
        if profile == "difi_tx_axis":
            bench = STREAM
        Path(work, "tb.sv").write_text(bench)
        subprocess.run(["iverilog", "-g2012", "-s", "tb", "-o", "sim", *rtl, "tb.sv"], cwd=work, check=True)
        subprocess.run(["vvp", "sim"], cwd=work, timeout=20, check=True)


if __name__ == "__main__":
    for name in PROFILES:
        run(name, 32, False)
    for bits in (64, 128):
        run("difi_subsystem", bits, True)
