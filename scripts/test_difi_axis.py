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


def run(profile, width, cdc):
    with tempfile.TemporaryDirectory() as work:
        with ZipFile(io.BytesIO(export(profile, width, cdc))) as archive:
            assert "package.tcl" in archive.namelist()
            assert ("driver.py" in archive.namelist()) == (profile == "difi_subsystem")
            archive.extractall(work)
        rtl = list(Path(work, "rtl").glob("*.v"))
        if profile != "difi_subsystem":
            subprocess.run(["iverilog", "-g2012", "-s", profile, "-tnull", *rtl], check=True)
            return
        clock = ".packet_aclk(pc)," if cdc else ""
        bench = BENCH.replace("WIDTH", str(width)).replace("PACKET_CLOCK", clock)
        Path(work, "tb.sv").write_text(bench)
        subprocess.run(["iverilog", "-g2012", "-s", "tb", "-o", "sim", *rtl, "tb.sv"], cwd=work, check=True)
        subprocess.run(["vvp", "sim"], cwd=work, timeout=20, check=True)


if __name__ == "__main__":
    for name in PROFILES:
        run(name, 32, False)
    for bits in (64, 128):
        run("difi_subsystem", bits, True)
