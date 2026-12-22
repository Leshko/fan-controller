// Case for a Raspberry Pi 3B / 3B+ with a CC1101 radio module in the lid.
//
// The module hangs from the lid, parts up and pins down, with its antenna
// connector through the back wall above the USB and Ethernet ports. The height
// follows from the jumper wires plugged onto its pins.
//
// Screws, all M3 with Allen-key heads: four 20 long close the case from below.
// The module takes two 6 long through its own holes or, if M3 does not fit those,
// two 8 long through the clamp. The Pi sits on pegs; its holes are too small.
//
// A second antenna connector can go through the back wall too, beside the
// module's: a panel-mount SMA jack ("bulkhead"), held by its nut. Wired to the
// Pi's GPIO4 (pin 7) and ground (pin 9), it carries the Pi's own transmitter, for
// fans on a band the module's board is not built for. It can also serve a second
// module. Set second_antenna to false for the case with one.
//
// The rack parts make the same case for 1U of a 10 inch rack: a faceplate on the
// port side, held by four M3 screws 12 long, with the ports and antenna in front.
//
// All sizes in mm. x runs from the SD card end (0) to the USB end (85), y from
// the HDMI side (0) to the GPIO side (56), z up from the table.

/* [What to show] */
part = "assembly"; // [assembly, base, lid, clamp, fit_test, rack_assembly, rack_base, rack_lid, rack_panel, mock_pi, mock_card, mock_module, mock_jack, mock_wires, mock_screws, lid_in_place]

/* [Radio module: measure yours] */
// Board size, without the antenna connector
module_length = 30;
module_width = 15;
module_thick = 1.6;
// From the antenna end of the board to the middle of the two holes
hole_from_end = 8;
// Between the middles of the two holes
hole_spacing = 9.7;
// Thickness of the square flange on the antenna connector
flange_thick = 1.6;
// Hole for the antenna connector (its thread is 6.35)
sma_hole = 7.2;
// How far the middle of the thread is above the middle of the board
sma_above_board = 0.4;
// Extra height of that hole, so the module can tilt in past its screw posts
sma_slot = 2;

/* [Second antenna connector] */
second_antenna = true;
// Middle of the second jack across the case; the module's is at module_y
second_antenna_y = 44;
// Height of its middle. Low enough that the hex inside clears the roof, high
// enough that it clears the USB openings below.
second_antenna_z = 33.5;
// Hole for the jack's thread (6.35)
second_antenna_hole = 6.6;
// Across the flat, for a jack with a flat on its thread; 0 for a round hole
second_antenna_flat = 0;
// Hole in the rack faceplate, for the antenna's own nut to pass
second_antenna_panel_hole = 11;

/* [Room for the jumper wires] */
header_base = 2.5;
jumper_plug = 14;
wire_bend = 10;

/* [Screws: M3, socket or button head] */
screw_pocket = 6.6;
screw_pocket_deep = 3.4;
screw_through = 3.4;
// The screws cut their own thread in this
screw_thread = 2.7;

/* [Case] */
wall = 2.4;
floor_thick = 2;
roof = 2.4;
gap = 0.5;      // around the Pi
fit = 0.15;     // between base and lid, each side
// Middle of the module across the case
module_y = 20;
// Angled top edges: SD card end, both long sides, antenna end
slope_front = 18;
slope_sides = 6;
slope_back = 3;
slope_floor = 1.5;
// Extra length at the SD card end, for two of the screws
front_room = 7.6;

/* [10 inch rack faceplate] */
panel_width = 254;
panel_height = 43.65;
panel_thick = 4;
// Between the middles of the left and right screws of the rack
rack_holes = 236.5;
rack_slot = [11, 6.8];
antenna_hole = 12;

/* [Hidden] */
rack = part[0] == "r" && part[1] == "a" && part[2] == "c" && part[3] == "k";
$fn = 48;
pi_x = 85; pi_y = 56; pi_thick = 1.6;
under_pi = 4;
holes = [[3.5, 3.5], [61.5, 3.5], [3.5, 52.5], [61.5, 52.5]];
case_screws = [[-5.3, 2.5], [-5.3, 53.5], [73, -5.3], [73, 61.3]];
boss = 4.8;      // radius
clamp_x = -9;    // from the antenna end of the board
clamp_thick = 3;
clamp_wide = 6;
clamp_side = module_width / 2 + 4;  // its screws, from the middle of the module
module_gap = 5;  // between module and roof: the flange and solder need about 3

pi_bottom = floor_thick + under_pi;
pi_top = pi_bottom + pi_thick;
split = pi_top + 7;
board_bottom = pi_top + wire_bend + jumper_plug + header_base;
board_top = board_bottom + module_thick;
roof_under = board_top + module_gap;
height = roof_under + roof;
back_inside = pi_x + gap;
board_end = back_inside - flange_thick;
sma_z = board_bottom + module_thick / 2 + sma_above_board;
tongue = wall / 2 - fit;
tongue_deep = 2;

echo(outside = [pi_x + 2 * (gap + wall) + front_room, pi_y + 2 * (5.3 + boss), height]);

module rounded(inset, z0, z1) {
  r = 3 + gap + wall - inset;
  o = gap + wall - inset;
  translate([0, 0, z0]) linear_extrude(z1 - z0)
    hull() for (x = [-o - front_room + r, pi_x + o - r], y = [-o + r, pi_y + o - r])
      translate([x, y]) circle(r);
}

// The outside of the closed case (inset 0) or the space inside it (inset wall).
// All slopes are 45 degrees, so the lid prints upside down without supports.
module body(inset, z0, z1) {
  // Keeps the sloped walls as thick as the straight ones
  thinner = inset * (2 - sqrt(2));
  o = gap + wall - inset;
  big = 200;
  // Cuts everything above a 45 degree slope that starts at a height
  module slope(size) if (size > 0) translate([0, 0, -size]) rotate([0, -45, 0])
    translate([-big, -big, 0]) cube([2 * big, 2 * big, big]);
  difference() {
    rounded(inset, z0, z1);
    translate([-o - front_room, 0, z1]) slope(slope_front - thinner);
    translate([pi_x + o, 0, z1]) rotate(180) slope(slope_back - thinner);
    translate([0, -o, z1]) rotate(90) slope(slope_sides - thinner);
    translate([0, pi_y + o, z1]) rotate(-90) slope(slope_sides - thinner);
    if (inset == 0) {
      translate([-o - front_room, 0, z0]) mirror([0, 0, 1]) slope(slope_floor);
      translate([pi_x + o, 0, z0]) rotate(180) mirror([0, 0, 1]) slope(slope_floor);
      translate([0, -o, z0]) rotate(90) mirror([0, 0, 1]) slope(slope_floor);
      translate([0, pi_y + o, z0]) rotate(-90) mirror([0, 0, 1]) slope(slope_floor);
    }
  }
}

// Only the part of the children between two heights
module between(z0, z1) intersection() { children(); box(-50, 150, -50, 150, z0, z1); }

module box(x0, x1, y0, y1, z0, z1)
  translate([x0, y0, z0]) cube([x1 - x0, y1 - y0, z1 - z0]);

// Openings for the ports; they run up to the split, so the Pi drops straight in.
module ports() {
  far = 10;
  back = back_inside - 1;
  box(back, back + far, 2, 18.5, pi_top - 0.6, pi_top + 14.2);        // Ethernet
  box(back, back + far, 21.1, 36.9, pi_top - 0.6, pi_top + 16.8);     // USB
  box(back, back + far, 39.1, 54.9, pi_top - 0.6, pi_top + 16.8);     // USB
  box(4.1, 17.1, -far, 0.6, pi_top - 3, split + 0.01);                // power
  box(23, 41, -far, 0.6, pi_top - 1, split + 0.01);                   // HDMI
  box(49, 58, -far, 0.6, pi_top - 1, split + 0.01);                   // audio
}

// The two angled ears beside the ports, each around one screw
module ears() for (side = [0, 1]) translate([73, side * pi_y, 0]) mirror([0, side, 0]) ear();
module ear() {
  out = -5.3 - boss;
  bevel = slope_floor + 0.2;  // never level with the case's own, which leaves slivers
  module layer(z, inner, outer, y) translate([0, 0, z]) linear_extrude(0.01)
    polygon([[-inner, -0.6], [inner, -0.6], [outer, y], [-outer, y]]);
  hull() {
    layer(0, 8.5, 4, out + bevel);
    layer(bevel, 10, 5.5, out);
    layer(26, 10, 5.5, out);
    layer(26 - out - 1.5, 10, 10, -1.6);
  }
}

// For the rack: blocks instead of the ears, flat at the back for the faceplate
back_outside = back_inside + wall;
module rack_blocks() for (side = [0, 1]) translate([0, side * pi_y, 0]) mirror([0, side, 0]) {
  out = -5.3 - boss;
  bevel = slope_floor + 0.2;
  // Nearly follows the case's slope; exactly level with it would leave slivers
  top = height - slope_sides - 0.3;
  hull() {
    rack_layer(0, out + bevel);
    rack_layer(bevel, out);
    rack_layer(top + out + gap + wall - 1.2, out);
    rack_layer(top + gap + wall - 0.7, -0.7);
  }
}
module rack_layer(z, y) translate([0, 0, z]) linear_extrude(0.01)
  polygon([[60, -0.6], [back_outside, -0.6], [back_outside, y], [67, y]]);

// Where the faceplate's screws go: two into the base, two into the lid
panel_screws = [for (y = [-5.3, pi_y + 5.3], z = [7.5, 27]) [y, z]];
module panel_screw_holes() if (rack) for (p = panel_screws)
  translate([back_outside - 9.5, p[0], p[1]]) rotate([0, 90, 0]) cylinder(d = screw_thread, h = 20);

module rack_panel() {
  mid_y = pi_y / 2;
  mid_z = height / 2;
  x = back_outside;
  difference() {
    union() {
      box(x, x + panel_thick, mid_y - panel_width / 2, mid_y + panel_width / 2, mid_z - panel_height / 2, mid_z + panel_height / 2);
      // Ribs against bending, between the case and the rack's rails
      for (side = [-1, 1], z = [-1, 1])
        translate([x - 4, mid_y + side * 69 - 29, mid_z + z * (panel_height / 2 - 2) - 2]) cube([5, 58, 4]);
    }
    // Ports
    box(x - 1, x + 20, 0, pi_y + 1, pi_top - 2.1, pi_top + 18.9);
    translate([x - 1, module_y, sma_z]) rotate([0, 90, 0]) cylinder(d = antenna_hole, h = 20);
    if (second_antenna)
      translate([x - 1, second_antenna_y, second_antenna_z]) rotate([0, 90, 0])
        cylinder(d = second_antenna_panel_hole, h = 20);
    for (p = panel_screws) translate([x - 1, p[0], p[1]]) rotate([0, 90, 0]) cylinder(d = screw_through, h = 20);
    for (side = [-1, 1]) {
      // Rack screws: 6.35 from the edges of the unit
      for (z = [-15.875, 15.875]) hull() for (s = [-1, 1])
        translate([x - 1, mid_y + side * rack_holes / 2 + s * (rack_slot[0] - rack_slot[1]) / 2, mid_z + z])
          rotate([0, 90, 0]) cylinder(d = rack_slot[1], h = 20);
      // To lead a cable through to the back
      hull() for (s = [-1, 1]) translate([x - 1, mid_y + side * 70 + s * 11, mid_z])
        rotate([0, 90, 0]) cylinder(d = 18, h = 20);
    }
  }
}
// Face down, turned to fit a 220 mm bed from corner to corner
module rack_panel_print() rotate(45) translate([0, 0, back_outside + panel_thick]) rotate([0, 90, 0])
  translate([0, -pi_y / 2, -height / 2]) rack_panel();

// The full case, solid, with its ears
module solid_case() { body(0, 0, height); if (rack) rack_blocks(); else ears(); }

module bosses(z0, z1) intersection() {
  solid_case();
  for (c = case_screws) translate([c[0], c[1], z0]) cylinder(r = boss, h = z1 - z0);
}

module base() difference() {
  union() {
    difference() {
      union() {
        difference() {
          between(0, split) solid_case();
          rounded(wall, floor_thick, split + 1);
        }
        bosses(0, split);
        // Cover over the SD card notch
        box(-9, -3.2, 17, 39, 0, pi_bottom + 2);
      }
      // Seat for the lid's tongue
      difference() {
        rounded(wall / 2, split - tongue_deep - 0.2, split + 1);
        rounded(wall + fit, split - tongue_deep - 1, split + 2);
      }
    }
    // The Pi sits on these, its holes over the pegs
    for (h = holes) translate([h[0], h[1], 0]) {
      cylinder(d = 6.5, h = pi_bottom);
      cylinder(d = 2.4, h = pi_top + 1.5);
      translate([0, 0, pi_top + 1.5]) cylinder(d1 = 2.4, d2 = 1.4, h = 1);
    }
  }
  ports();
  panel_screw_holes();
  // SD card: a notch open to the front and below
  box(-50, 3, 18.6, 37.4, -1, pi_bottom + 0.4);
  for (c = case_screws) translate([c[0], c[1], -0.01]) {
    cylinder(d = screw_through, h = 50);
    cylinder(d = screw_pocket, h = screw_pocket_deep);
    // Two thin steps, so the top of the pocket prints as bridges, not in the air
    intersection() {
      cylinder(d = screw_pocket, h = 10);
      union() {
        translate([-screw_pocket / 2, -screw_through / 2, 0]) cube([screw_pocket, screw_through, screw_pocket_deep + 0.2]);
        translate([-screw_through / 2, -screw_through / 2, 0]) cube([screw_through, screw_through, screw_pocket_deep + 0.4]);
      }
    }
  }
  for (x = [14:6:50]) hull() for (y = [14, 42])
    translate([x, y, -1]) cylinder(d = 2.4, h = floor_thick + 2);
}

module lid() difference() {
  union() {
    difference() {
      between(split, height) solid_case();
      body(wall, floor_thick, roof_under);
    }
    // Tongue into the base
    difference() {
      rounded(wall - tongue, split - tongue_deep, split + 0.01);
      rounded(wall, split - tongue_deep - 1, split + 1);
    }
    bosses(split, roof_under + 0.1);
    // Nothing below may stick out through the slopes
    intersection() {
      body(0, 0, height);
      union() {
        // Columns that hold the Pi down
        for (h = holes) {
          translate([h[0], h[1], pi_top + 0.1]) cylinder(d = 6, h = roof_under - pi_top);
          wall_y = h[1] < pi_y / 2 ? -gap - 0.1 : pi_y + gap + 0.1;
          box(h[0] - 1, h[0] + 1, min(h[1], wall_y), max(h[1], wall_y), split + 0.4, roof_under + 0.1);
        }
        // Posts the module rests on and can screw to
        for (s = [-1, 1]) translate([board_end - hole_from_end, module_y + s * hole_spacing / 2, board_top])
          cylinder(d1 = 5, d2 = 8.5, h = module_gap + 0.1);
        // Posts for the clamp, beside the module
        for (s = [-1, 1]) translate([board_end + clamp_x, module_y + s * clamp_side, board_bottom + 0.4])
          cylinder(d1 = 7, d2 = 9, h = roof_under - board_bottom);
      }
    }
  }
  ports();
  panel_screw_holes();
  // Room for the pegs
  for (h = holes) translate([h[0], h[1], 0]) cylinder(d = 3, h = pi_top + 4);
  for (c = case_screws) translate([c[0], c[1], 0]) cylinder(d = screw_thread, h = screw_pocket_deep + 21.2);
  for (s = [-1, 1]) {
    translate([board_end - hole_from_end, module_y + s * hole_spacing / 2, board_top - 1])
      cylinder(d = screw_thread, h = 1 + module_gap + roof - 1);
    translate([board_end + clamp_x, module_y + s * clamp_side, board_bottom - 1])
      cylinder(d = screw_thread, h = roof_under + roof - 1 - (board_bottom - 1));
  }
  // Antenna connector
  hull() for (z = [0, sma_slot])
    translate([back_inside - 1, module_y, sma_z - z]) rotate([0, 90, 0]) cylinder(d = sma_hole, h = wall + 2);
  if (second_antenna) second_antenna_hole();
  // Air
  for (x = [14:6:50]) hull() for (y = [10, 46])
    translate([x, y, roof_under - 1]) cylinder(d = 2.4, h = roof + 2);
  for (x = [12:6:54]) box(x - 1.2, x + 1.2, pi_y - 0.4, pi_y + 10, split + 4, roof_under - 5);
}

// The second jack's hole, through the back wall
module second_antenna_hole()
  translate([back_inside - 1, second_antenna_y, second_antenna_z]) rotate([0, 90, 0])
    intersection() {
      cylinder(d = second_antenna_hole, h = wall + 2);
      if (second_antenna_flat > 0)
        translate([-second_antenna_hole, -second_antenna_hole / 2, 0])
          cube([second_antenna_flat - second_antenna_hole / 2 + second_antenna_hole, second_antenna_hole, wall + 2]);
    }

// Presses the module against its posts, whatever the size of its holes
module clamp() difference() {
  hull() for (s = [-1, 1]) translate([0, s * clamp_side, 0]) cylinder(d = clamp_wide + 1.5, h = clamp_thick);
  for (s = [-1, 1]) translate([0, s * clamp_side, -1]) cylinder(d = screw_through, h = clamp_thick + 2);
}
module clamp_in_place() translate([board_end + clamp_x, module_y, board_bottom - clamp_thick - 0.02]) clamp();

module lid_print() translate([0, pi_y, height]) rotate([180, 0, 0]) lid();

// The corner of the lid around the module, and the clamp: a quick print to try the fit.
module fit_test() {
  translate([0, pi_y, height]) rotate([180, 0, 0]) intersection() {
    lid();
    box(board_end - module_length - 2, 100, module_y - 17, module_y + 17, sma_z - 7, height + 1);
  }
  translate([45, pi_y - module_y, 0]) clamp();
}

// ---- Stand-ins for checking that everything clears ----

module mock_pi() {
  difference() {
    translate([0, 0, pi_bottom + 0.01]) linear_extrude(pi_thick - 0.01)
      hull() for (x = [3, pi_x - 3], y = [3, pi_y - 3]) translate([x, y]) circle(3);
    for (h = holes) translate([h[0], h[1], 0]) cylinder(d = 2.75, h = 20);
  }
  t = pi_top - 0.01;
  box(66, 87.2, 2.25, 18.25, t, t + 13.5);
  for (y = [29, 47]) { box(69.5, 87.2, y - 6.6, y + 6.6, t, t + 16); box(86.6, 87.1, y - 7.4, y + 7.4, t + 0.1, t + 16.3); }
  box(6.8, 14.4, -1.3, 5, t, t + 3);
  box(24.5, 39.5, -1.5, 11.5, t, t + 6.5);
  box(50, 57, 0, 12.5, t, t + 6); box(50.5, 56.5, -2.5, 0.1, t, t + 6);
  box(7.1, 57.9, 50, 55, t, t + 8.5);
}

// A panel-mount SMA jack: hex body inside, thread through the wall, nut outside
module mock_jack() if (second_antenna)
  translate([back_inside, second_antenna_y, second_antenna_z]) rotate([0, 90, 0]) {
    translate([0, 0, -11]) cylinder(d = 4, h = 6);                      // solder cup
    translate([0, 0, -5]) cylinder(d = 9.2, h = 5 - 0.01, $fn = 6);      // body hex
    cylinder(d = 6.35, h = wall + 8);                                    // thread
    translate([0, 0, wall + 0.01]) cylinder(d = 9.2, h = 2.5, $fn = 6); // nut
  }

module mock_card() box(-2.5, 12, 22, 34, pi_bottom - 1.5, pi_bottom);

module mock_module() {
  difference() {
    box(board_end - module_length, board_end, module_y - module_width / 2, module_y + module_width / 2, board_bottom, board_top - 0.01);
    for (s = [-1, 1]) translate([board_end - hole_from_end, module_y + s * hole_spacing / 2, 0]) cylinder(d = 3, h = 100);
  }
  translate([board_end - 0.01, module_y - 3.2, sma_z - 3.2]) cube([flange_thick, 6.4, 6.4]);
  translate([board_end, module_y, sma_z]) rotate([0, 90, 0]) cylinder(d = 6.35, h = 9.5);
}

// Jumper plugs on the module (with their wires bending below) and on the Pi
module mock_wires() {
  c = board_end - module_length + 4;
  box(c - 2.6, c + 2.6, module_y - 5.1, module_y + 5.1, board_bottom - header_base - jumper_plug - 6, board_bottom - 0.01);
  box(27.4, 37.6, 50, 55, pi_top + 8.5, pi_top + 8.5 + jumper_plug + 6);
}

// Heads 5.7 x 3; the shafts are drawn thin, since the real ones cut into the lid.
module mock_screws() {
  for (c = case_screws) translate([c[0], c[1], screw_pocket_deep]) mock_screw(20);
  for (s = [-1, 1]) translate([board_end + clamp_x, module_y + s * clamp_side, board_bottom - clamp_thick - 0.04]) mock_screw(8);
}
module mock_rack_screws() for (p = panel_screws)
  translate([back_outside + panel_thick + 0.02, p[0], p[1]]) rotate([0, -90, 0]) mock_screw(12);
// The rack's rails behind the faceplate
module mock_rack_rails() for (side = [-1, 1])
  translate([back_outside - 20.02, pi_y / 2 + side * 120 - 9, -20]) cube([20, 18, 90]);
module mock_screw(long) {
  translate([0, 0, -3.02]) cylinder(d = 5.7, h = 3);
  translate([0, 0, -0.1]) cylinder(d = 2.6, h = long + 0.1);
}

if (part == "outside") body(0, 0, height);
if (part == "inside") body(wall, floor_thick, roof_under);
if (part == "mock_screws") mock_screws();
if (part == "base") base();
if (part == "lid") lid_print();
if (part == "clamp") clamp();
if (part == "clamp_in_place") clamp_in_place();
if (part == "lid_in_place") lid();
if (part == "fit_test") fit_test();
if (part == "rack_base") base();
if (part == "rack_lid") lid_print();
if (part == "rack_lid_in_place") lid();
if (part == "rack_panel") rack_panel_print();
if (part == "rack_panel_in_place") rack_panel();
if (part == "mock_rack_screws") mock_rack_screws();
if (part == "mock_rack_rails") mock_rack_rails();
if (part == "mock_pi") mock_pi();
if (part == "mock_card") mock_card();
if (part == "mock_module") mock_module();
if (part == "mock_jack") mock_jack();
if (part == "mock_wires") mock_wires();
if (part == "assembly" || part == "rack_assembly") {
  color("SteelBlue") base();
  if (rack) color("Gray") rack_panel();
  color("LightSteelBlue", 0.45) lid();
  color("Green") mock_pi();
  color("Black") mock_card();
  color("RoyalBlue") mock_module();
  color("Gold") mock_jack();
  color("Orange") clamp_in_place();
  color("Silver") mock_screws();
  color("DimGray") mock_wires();
}
