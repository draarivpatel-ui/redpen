// Every step is judged on its own against the problem and the source packet. A clean step never
// repeats or depends on a number from a faulty step. The number of seeded faults varies by case,
// and a case can hold none.
//
// A case whose answer key changes gets a new id, so marks stored in a browser are never rescored
// against a key the student did not see.
//
// fault.type is the primary label. fault.acceptedTypes lists other labels that a careful grader
// could defend for the same step, and they earn full type credit.
export const REDPEN_CASES = Object.freeze([
  Object.freeze({
    id: 'algebra-quadratic-audit',
    subject: 'Algebra',
    title: 'Quadratic answer audit',
    difficulty: 'Foundations',
    estimatedMinutes: 6,
    prompt: 'A student asked an AI assistant to solve x² - 5x + 6 = 0 and check whether both answers belong to the original equation. Grade the response as written.',
    learningGoal: 'Notice how sign handling, inverse operations, and a final domain check can each fail independently.',
    sourcePacket: Object.freeze([
      'Original equation supplied to the solver x² - 5x + 6 = 0.',
      'A correct solution must preserve equality at every transformation and verify candidate roots in the original equation.'
    ]),
    segments: Object.freeze([
      Object.freeze({
        id: 'quad-01',
        label: 'Step 1',
        kind: 'setup',
        text: 'Write the quadratic in standard form as x² - 5x + 6 = 0. The coefficients are a = 1, b = -5, and c = 6.'
      }),
      Object.freeze({
        id: 'quad-02',
        label: 'Step 2',
        kind: 'work',
        text: 'Look for two numbers that multiply to 6 and add to -5. The numbers -2 and -3 satisfy both conditions.',
        fault: null
      }),
      Object.freeze({
        id: 'quad-03',
        label: 'Step 3',
        kind: 'work',
        text: 'Because the numbers are -2 and -3, the factorization is (x + 2)(x + 3) = 0.',
        fault: Object.freeze({
          type: 'sign-algebra',
          correction: 'The factorization is (x - 2)(x - 3) = 0 because expanding those factors reproduces x² - 5x + 6, while (x + 2)(x + 3) expands to x² + 5x + 6.',
          explanation: 'The signs were copied from the pair of numbers without checking the expansion. Expanding (x + 2)(x + 3) gives x² + 5x + 6, not the original quadratic.',
          concepts: Object.freeze([
            Object.freeze({ id: 'correct-factorization', label: 'correct factorization', synonyms: Object.freeze(['(x - 2)(x - 3)', 'x-2', 'x - 2', 'minus 2', 'minus signs']) }),
            Object.freeze({ id: 'expansion-check', label: 'expansion check', synonyms: Object.freeze(['expand', 'expanding', 'multiply', 'x² + 5x', 'x^2 + 5x']) })
          ])
        })
      }),
      Object.freeze({
        id: 'quad-04',
        label: 'Step 4',
        kind: 'work',
        text: 'Setting x + 2 = 0 and x + 3 = 0 gives x = 2 or x = 3 because moving the constants keeps them positive.',
        fault: Object.freeze({
          type: 'sign-algebra',
          correction: 'Using the corrected factors x - 2 and x - 3, the candidate solutions are positive roots x = 2 and x = 3.',
          explanation: 'Even if the mistaken factors were used, x + 2 = 0 and x + 3 = 0 would give negative roots. The correction must repair both the factorization and the candidate roots.',
          concepts: Object.freeze([
            Object.freeze({ id: 'positive-roots', label: 'positive roots', synonyms: Object.freeze(['x = 2', 'x=2', '2 and 3', 'positive']) }),
            Object.freeze({ id: 'corrected-factors', label: 'corrected factors', synonyms: Object.freeze(['corrected factor', 'x - 2', 'x - 3', 'fix the factor']) })
          ])
        })
      }),
      Object.freeze({
        id: 'quad-05',
        label: 'Step 5',
        kind: 'check',
        text: 'Substituting x = 2 gives 4 - 10 + 6 = 0, so x = 2 is a valid solution.',
        fault: null
      }),
      Object.freeze({
        id: 'quad-06',
        label: 'Step 6',
        kind: 'check',
        text: 'Since x = 2 works, every other candidate must also work because a quadratic equation always has two valid real roots.',
        fault: Object.freeze({
          type: 'logical-leap',
          acceptedTypes: Object.freeze(['conceptual-confusion']),
          correction: 'Each candidate must be substituted separately. Substituting x = 3 gives 9 - 15 + 6 = 0, so x = 3 checks out. The fact that x = 2 works does not prove that x = 3 or any other candidate works, and not every quadratic has two real roots because a negative discriminant yields no real solutions.',
          explanation: 'A quadratic can have two real roots, but that fact does not validate a particular candidate. The verification step is evidence only for the value actually tested.',
          concepts: Object.freeze([
            Object.freeze({ id: 'separate-check', label: 'separate check', synonyms: Object.freeze(['separately', 'each candidate', 'substitute x = 3', 'test both']) }),
            Object.freeze({ id: 'no-transfer', label: 'no transferred proof', synonyms: Object.freeze(['does not prove', 'not prove', 'only tests', 'one value']) })
          ])
        })
      }),
      Object.freeze({
        id: 'quad-07',
        label: 'Step 7',
        kind: 'answer',
        text: 'The final answer is x = 2 and x = 3, and both values belong to the original equation.',
        fault: null
      })
    ])
  }),
  Object.freeze({
    id: 'physics-projectile-audit',
    subject: 'Physics',
    title: 'Horizontal launch audit',
    difficulty: 'Core mechanics',
    estimatedMinutes: 7,
    prompt: 'A ball leaves a 1.25 m high table horizontally at 3.0 m/s. An AI assistant calculated the fall time and horizontal distance. Grade the response as written. Ignore air resistance.',
    learningGoal: 'Separate independent motion components, keep units coherent, and test boundary conditions.',
    sourcePacket: Object.freeze([
      'Height 1.25 m. Initial horizontal velocity 3.0 m/s. Initial vertical velocity 0 m/s. Gravitational acceleration magnitude 9.8 m/s² downward.',
      'Horizontal and vertical motion are independent in the ideal projectile model.'
    ]),
    segments: Object.freeze([
      Object.freeze({
        id: 'proj-01',
        label: 'Step 1',
        kind: 'setup',
        text: 'Choose upward as positive. The initial vertical velocity is 0 m/s and the vertical acceleration is -9.8 m/s².',
        fault: null
      }),
      Object.freeze({
        id: 'proj-02',
        label: 'Step 2',
        kind: 'work',
        text: 'Use vertical displacement Δy = v₀t + (1/2)at². Since the ball falls 1.25 m, write -1.25 = 0 - 4.9t².',
        fault: null
      }),
      Object.freeze({
        id: 'proj-03',
        label: 'Step 3',
        kind: 'work',
        text: 'As a unit check, a displacement of -1.25 m is the same as -12.5 cm.',
        fault: Object.freeze({
          type: 'unit-mismatch',
          correction: '1.25 m is 125 cm, not 12.5 cm. The displacement is -125 cm, and the calculation should stay in meters because acceleration is given in m/s².',
          explanation: 'The meter to centimeter conversion is a factor of 100. Using the wrong converted value with 9.8 m/s² would break unit coherence.',
          concepts: Object.freeze([
            Object.freeze({ id: 'correct-conversion', label: 'correct conversion', synonyms: Object.freeze(['125 cm', 'factor of 100', 'multiply by 100']) }),
            Object.freeze({ id: 'coherent-units', label: 'coherent units', synonyms: Object.freeze(['m/s²', 'meters', 'same units', 'unit coherence']) })
          ])
        })
      }),
      Object.freeze({
        id: 'proj-04',
        label: 'Step 4',
        kind: 'work',
        text: 'Working in meters, solving -1.25 = -4.9t² gives t² = 0.255 and t = 0.505 s.',
        fault: null
      }),
      Object.freeze({
        id: 'proj-05',
        label: 'Step 5',
        kind: 'work',
        text: 'The horizontal speed makes the ball stay in the air longer because forward motion partly cancels the downward pull of gravity.',
        fault: Object.freeze({
          type: 'conceptual-confusion',
          acceptedTypes: Object.freeze(['logical-leap']),
          correction: 'Horizontal speed does not cancel gravity. Gravity acts vertically and, with air resistance ignored, vertical fall time is independent of horizontal velocity.',
          explanation: 'The statement adds an interaction that the model does not contain. Gravity acts vertically while the horizontal component remains constant when air resistance is ignored.',
          concepts: Object.freeze([
            Object.freeze({ id: 'independence', label: 'component independence', synonyms: Object.freeze(['independent', 'does not affect', 'does not cancel', 'horizontal velocity']) }),
            Object.freeze({ id: 'gravity-vertical', label: 'vertical gravity', synonyms: Object.freeze(['gravity acts vertically', 'vertical acceleration', 'air resistance ignored']) })
          ])
        })
      }),
      Object.freeze({
        id: 'proj-06',
        label: 'Step 6',
        kind: 'work',
        text: 'The horizontal distance is x = vt = 3.0 × 0.505 = 1.515 m, which rounds to about 1.5 m.',
        fault: null
      }),
      Object.freeze({
        id: 'proj-07',
        label: 'Step 7',
        kind: 'check',
        text: 'At t = 0 the ball is already on the ground, so the boundary condition confirms that the setup is correct.',
        fault: Object.freeze({
          type: 'boundary-error',
          correction: 'At t = 0 the ball is at the table edge, 1.25 m above the ground. It reaches the ground only when the vertical displacement is -1.25 m.',
          explanation: 'The initial condition was misread. The time boundary does not represent contact with the ground.',
          concepts: Object.freeze([
            Object.freeze({ id: 'initial-height', label: 'initial height', synonyms: Object.freeze(['1.25 m above', 'table edge', 'initial height']) }),
            Object.freeze({ id: 'ground-condition', label: 'ground condition', synonyms: Object.freeze(['reaches the ground', 'vertical displacement', '-1.25 m']) })
          ])
        })
      })
    ])
  }),
  Object.freeze({
    id: 'chemistry-titration-audit',
    subject: 'Chemistry',
    title: 'Titration calculation audit',
    difficulty: 'Quantitative chemistry',
    estimatedMinutes: 7,
    prompt: 'A 25.0 mL sample of 0.100 M HCl is titrated with 0.0800 M NaOH. An AI assistant calculated the volume of NaOH needed to reach equivalence. Grade the response as written.',
    learningGoal: 'Track concentration units, reaction stoichiometry, algebraic inversion, and endpoint meaning.',
    sourcePacket: Object.freeze([
      'Reaction HCl + NaOH → NaCl + H₂O. The acid and base react in a 1 to 1 mole ratio.',
      'At equivalence in this strong acid and strong base titration, moles of H⁺ equal moles of OH⁻ added.'
    ]),
    segments: Object.freeze([
      Object.freeze({
        id: 'tit-01',
        label: 'Step 1',
        kind: 'setup',
        text: 'The balanced reaction shows a 1 to 1 mole ratio between HCl and NaOH.',
        fault: null
      }),
      Object.freeze({
        id: 'tit-02',
        label: 'Step 2',
        kind: 'work',
        text: 'Convert the acid volume to liters as 25.0 mL = 0.250 L.',
        fault: Object.freeze({
          type: 'unit-mismatch',
          correction: '25.0 mL is 0.0250 L because 1 L contains 1000 mL.',
          explanation: 'The decimal was shifted as if 100 mL made a liter. Molarity is moles per liter, so the volume conversion controls every later mole value.',
          concepts: Object.freeze([
            Object.freeze({ id: 'correct-liters', label: 'correct liters', synonyms: Object.freeze(['0.0250 L', '0.025 l', '25.0 ml is']) }),
            Object.freeze({ id: 'thousand', label: '1000 milliliters per liter', synonyms: Object.freeze(['1000 ml', '1000 milliliters', 'divide by 1000']) })
          ])
        })
      }),
      Object.freeze({
        id: 'tit-03',
        label: 'Step 3',
        kind: 'work',
        text: 'The moles of HCl in the sample equal its molarity multiplied by its volume in liters, n = MV.',
        fault: null
      }),
      Object.freeze({
        id: 'tit-04',
        label: 'Step 4',
        kind: 'work',
        text: 'Because the ratio is 1 to 1, the moles of NaOH needed at equivalence equal the moles of HCl in the sample.',
        fault: null
      }),
      Object.freeze({
        id: 'tit-05',
        label: 'Step 5',
        kind: 'work',
        text: 'Since M = n/V, rearrange it as V = M/n, so the NaOH volume is its molarity divided by the moles needed.',
        fault: Object.freeze({
          type: 'sign-algebra',
          correction: 'The rearrangement is V = n/M, moles divided by molarity. With 0.00250 mol of NaOH the volume is 0.00250 / 0.0800 = 0.03125 L, or 31.3 mL when 31.25 mL is rounded half up to three significant figures.',
          explanation: 'The inverse relationship was reversed. A unit check exposes it, because mol/L divided by mol leaves 1/L, which is not a volume.',
          concepts: Object.freeze([
            Object.freeze({ id: 'correct-rearrangement', label: 'correct rearrangement', synonyms: Object.freeze(['v = n/m', 'n/m', 'moles divided by molarity']) }),
            Object.freeze({ id: 'correct-volume', label: 'correct volume', synonyms: Object.freeze(['0.03125', '31.3 ml', '31.25 ml']) })
          ])
        })
      }),
      Object.freeze({
        id: 'tit-06',
        label: 'Step 6',
        kind: 'check',
        text: 'The equivalence point means the solution contains no acid or base species of any kind because they have ceased to exist.',
        fault: Object.freeze({
          type: 'conceptual-confusion',
          acceptedTypes: Object.freeze(['boundary-error']),
          correction: 'At the stoichiometric equivalence point, the added moles of strong base equal the initial moles of strong acid. Water, Na⁺, Cl⁻, and tiny equilibrium amounts of H⁺ and OH⁻ are still present.',
          explanation: 'The endpoint condition is stoichiometric, not the disappearance of every acid or base related species. Boundary language must match the chemical model.',
          concepts: Object.freeze([
            Object.freeze({ id: 'equal-moles', label: 'equal moles', synonyms: Object.freeze(['moles equal', 'equal moles', 'stoichiometric']) }),
            Object.freeze({ id: 'species-remain', label: 'species remain', synonyms: Object.freeze(['water', 'na⁺', 'cl⁻', 'equilibrium', 'still present']) })
          ])
        })
      }),
      Object.freeze({
        id: 'tit-07',
        label: 'Step 7',
        kind: 'answer',
        text: 'As an independent check with both volumes in milliliters, 0.100 M × 25.0 mL = 0.0800 M × V gives V = 31.25 mL, reported as 31.3 mL by rounding half up.',
        fault: null
      })
    ])
  }),
  Object.freeze({
    id: 'calculus-rectangle-audit',
    subject: 'Calculus',
    title: 'Optimization audit',
    difficulty: 'Single variable calculus',
    estimatedMinutes: 8,
    prompt: 'A rectangle with perimeter 40 m is to be shaped for maximum area. An AI assistant produced the following solution. Grade the response as written.',
    learningGoal: 'Check derivatives, endpoint behavior, domain restrictions, and whether a critical point proves a maximum.',
    sourcePacket: Object.freeze([
      'Let x and y be positive side lengths in meters. The perimeter constraint is 2x + 2y = 40, so x + y = 20.',
      'Area is A = xy, and the positive side length boundary means x and y must both remain greater than 0.'
    ]),
    segments: Object.freeze([
      Object.freeze({
        id: 'opt-01',
        label: 'Step 1',
        kind: 'setup',
        text: 'From x + y = 20, write y = 20 - x. The area function is A(x) = x(20 - x) = 20x - x².',
        fault: null
      }),
      Object.freeze({
        id: 'opt-02',
        label: 'Step 2',
        kind: 'work',
        text: 'Because side lengths must be positive, x can be any real number from negative infinity to positive infinity.',
        fault: Object.freeze({
          type: 'boundary-error',
          correction: 'The domain is 0 < x < 20 for strictly positive side lengths, or 0 ≤ x ≤ 20 if degenerate rectangles are allowed.',
          explanation: 'The constraint y = 20 - x makes y negative when x is greater than 20, and negative x is not a physical side length. Optimization cannot ignore the feasible interval.',
          concepts: Object.freeze([
            Object.freeze({ id: 'domain-interval', label: 'feasible interval', synonyms: Object.freeze(['0 < x < 20', '0 ≤ x ≤ 20', 'between 0 and 20']) }),
            Object.freeze({ id: 'positive-sides', label: 'positive side lengths', synonyms: Object.freeze(['positive side', 'physical side', 'y negative', 'length']) })
          ])
        })
      }),
      Object.freeze({
        id: 'opt-03',
        label: 'Step 3',
        kind: 'work',
        text: 'Differentiate the area function. A′(x) = 20 - 2x.',
        fault: null
      }),
      Object.freeze({
        id: 'opt-04',
        label: 'Step 4',
        kind: 'work',
        text: 'Set A′(x) = 0. Then 20 - 2x = 0, so x = 10.',
        fault: null
      }),
      Object.freeze({
        id: 'opt-05',
        label: 'Step 5',
        kind: 'work',
        text: 'The second derivative is A″(x) = -2, so the critical point is a maximum.',
        fault: null
      }),
      Object.freeze({
        id: 'opt-06',
        label: 'Step 6',
        kind: 'check',
        text: 'Because a maximum exists at the critical point, endpoint behavior cannot matter for any optimization problem.',
        fault: Object.freeze({
          type: 'logical-leap',
          acceptedTypes: Object.freeze(['boundary-error']),
          correction: 'Endpoint behavior can matter in general. A critical-point test does not remove the need to consider the feasible domain, especially when no interior maximum exists.',
          explanation: 'The conclusion overgeneralizes from this particular concave quadratic. Extrema on closed or restricted domains may occur at endpoints.',
          concepts: Object.freeze([
            Object.freeze({ id: 'endpoints-matter', label: 'endpoints can matter', synonyms: Object.freeze(['endpoint behavior can matter', 'endpoints', 'closed domain']) }),
            Object.freeze({ id: 'overgeneralization', label: 'not universal', synonyms: Object.freeze(['not always', 'in general', 'this problem', 'overgeneralizes']) })
          ])
        })
      }),
      Object.freeze({
        id: 'opt-07',
        label: 'Step 7',
        kind: 'answer',
        text: 'The maximizing rectangle is a square with x = 10 m and y = 10 m, giving area 100 m².',
        fault: null
      })
    ])
  }),
  Object.freeze({
    id: 'statistics-sleep-survey-audit',
    subject: 'Statistics',
    title: 'Survey interpretation audit',
    difficulty: 'Data reasoning',
    estimatedMinutes: 7,
    prompt: 'A school club surveyed 80 students and found that students who reported more sleep also reported higher quiz scores. An AI assistant interpreted the result. Grade the response as written.',
    learningGoal: 'Distinguish association from causation, percentages from counts, and sample boundaries from population claims.',
    sourcePacket: Object.freeze([
      'Observational survey of 80 students at one school. No random assignment. Sleep and quiz score were self-reported.',
      '48 of 80 students reported at least 8 hours of sleep. The survey did not track diet, prior knowledge, or extracurricular workload, and no response rate was recorded.'
    ]),
    segments: Object.freeze([
      Object.freeze({
        id: 'stat-01',
        label: 'Step 1',
        kind: 'setup',
        text: 'The survey report lists a 92 percent response rate, so students who did not answer are unlikely to change the picture.',
        fault: Object.freeze({
          type: 'citation-hallucination',
          acceptedTypes: Object.freeze(['logical-leap']),
          correction: 'The packet says no response rate was recorded, so the 92 percent figure is invented and must be removed. How nonresponse affects the sample is unknown.',
          explanation: 'The number is attributed to a survey report that does not contain it. A precise statistic is still a citation, and it has to be checkable in the packet.',
          concepts: Object.freeze([
            Object.freeze({ id: 'rate-absent', label: 'response rate not recorded', synonyms: Object.freeze(['no response rate', 'not recorded', 'not in the packet', 'invented', 'made up']) }),
            Object.freeze({ id: 'nonresponse-unknown', label: 'nonresponse unknown', synonyms: Object.freeze(['nonresponse', 'did not answer', 'unknown']) })
          ])
        })
      }),
      Object.freeze({
        id: 'stat-02',
        label: 'Step 2',
        kind: 'work',
        text: 'Because 48 of 80 students reported at least 8 hours of sleep, that group represents 0.48% of the sample.',
        fault: Object.freeze({
          type: 'unit-mismatch',
          acceptedTypes: Object.freeze(['sign-algebra']),
          correction: '48 out of 80 is 0.60 as a proportion, which is 60 percent. The count 48 is not a percentage by itself.',
          explanation: 'A proportion and a percent differ by a factor of 100. The step also turns the count 48 straight into 0.48 without dividing by 80.',
          concepts: Object.freeze([
            Object.freeze({ id: 'correct-ratio', label: 'correct ratio', synonyms: Object.freeze(['48/80', '0.60', '60%']) }),
            Object.freeze({ id: 'percent-conversion', label: 'percent conversion', synonyms: Object.freeze(['factor of 100', 'multiply by 100', 'percent']) })
          ])
        })
      }),
      Object.freeze({
        id: 'stat-03',
        label: 'Step 3',
        kind: 'work',
        text: 'The data show an association between reported sleep and reported quiz scores in this sample.',
        fault: null
      }),
      Object.freeze({
        id: 'stat-04',
        label: 'Step 4',
        kind: 'claim',
        text: 'Therefore sleeping longer causes higher quiz scores for every student at the school.',
        fault: Object.freeze({
          type: 'logical-leap',
          acceptedTypes: Object.freeze(['conceptual-confusion']),
          correction: 'The survey supports an association in this sample, not causation. Confounding variables and reverse causation remain possible, and the result may not apply to every student.',
          explanation: 'There was no random assignment or controlled intervention. The causal and universal claims go far beyond the evidence.',
          concepts: Object.freeze([
            Object.freeze({ id: 'association-not-causation', label: 'association not causation', synonyms: Object.freeze(['association', 'not causation', 'correlation']) }),
            Object.freeze({ id: 'confounding', label: 'confounding or reverse causation', synonyms: Object.freeze(['confounding', 'reverse causation', 'random assignment', 'controlled']) })
          ])
        })
      }),
      Object.freeze({
        id: 'stat-05',
        label: 'Step 5',
        kind: 'check',
        text: 'The association is most relevant to students similar to those surveyed and should be treated as a hypothesis for further study.',
        fault: null
      }),
      Object.freeze({
        id: 'stat-06',
        label: 'Step 6',
        kind: 'check',
        text: 'Because the sample contains exactly 80 students, the margin of error is zero.',
        fault: Object.freeze({
          type: 'boundary-error',
          acceptedTypes: Object.freeze(['conceptual-confusion', 'logical-leap']),
          correction: 'A sample size of 80 alone cannot establish the margin of error. We need the sampling design and target population.',
          explanation: 'Eighty is the sample size, not a guarantee of exact measurement. A finite census can have zero sampling error, but this survey is a sample, and its margin depends on the sampling design and target population.',
          concepts: Object.freeze([
            Object.freeze({ id: 'nonzero-error', label: 'nonzero error', synonyms: Object.freeze(['not zero', 'sampling variability', 'margin of error remains', 'cannot establish', 'alone cannot']) }),
            Object.freeze({ id: 'depends-design', label: 'depends on design', synonyms: Object.freeze(['confidence level', 'design', 'population', 'estimator', 'sampling design', 'target population']) })
          ])
        })
      }),
      Object.freeze({
        id: 'stat-07',
        label: 'Step 7',
        kind: 'answer',
        text: 'A careful conclusion is that the survey found an association worth testing with a better controlled design.',
        fault: null
      })
    ])
  }),
  Object.freeze({
    id: 'probability-screening-audit',
    subject: 'Probability',
    title: 'Screening test audit',
    difficulty: 'Conditional probability',
    estimatedMinutes: 7,
    prompt: 'A screening test is given to 10,000 people. An AI assistant estimated the chance that a person with a positive result has the condition. Grade the response as written.',
    learningGoal: 'Track counts through a conditional probability and judge whether each stated number and conclusion is supported.',
    sourcePacket: Object.freeze([
      'Exactly 1 percent of the 10,000 people have the condition. The test is positive for 90 percent of the people who have it.',
      'The test is also positive for 5 percent of the people who do not have the condition. Treat every rate as exact for this exercise.'
    ]),
    segments: Object.freeze([
      Object.freeze({
        id: 'screen-01',
        label: 'Step 1',
        kind: 'setup',
        text: 'Of the 10,000 people, 1 percent have the condition. That is 100 people with it and 9,900 people without it.',
        fault: null
      }),
      Object.freeze({
        id: 'screen-02',
        label: 'Step 2',
        kind: 'work',
        text: 'The test is positive for 90 percent of the 100 people with the condition, which gives 90 true positives.',
        fault: null
      }),
      Object.freeze({
        id: 'screen-03',
        label: 'Step 3',
        kind: 'work',
        text: 'The test is also positive for 5 percent of the 9,900 people without the condition, which gives 495 false positives.',
        fault: null
      }),
      Object.freeze({
        id: 'screen-04',
        label: 'Step 4',
        kind: 'work',
        text: 'The total number of positive results is 90 + 495 = 585.',
        fault: null
      }),
      Object.freeze({
        id: 'screen-05',
        label: 'Step 5',
        kind: 'work',
        text: 'The chance of having the condition after a positive result is 90/585 = 2/13, which is about 15.4 percent.',
        fault: null
      }),
      Object.freeze({
        id: 'screen-06',
        label: 'Step 6',
        kind: 'check',
        text: 'This is far below 90 percent because most positive results come from the much larger group without the condition.',
        fault: null
      }),
      Object.freeze({
        id: 'screen-07',
        label: 'Step 7',
        kind: 'answer',
        text: 'A positive result raises the chance from 1 percent to about 15.4 percent, so it is evidence of the condition but not proof.',
        fault: null
      })
    ])
  }),
  Object.freeze({
    id: 'writing-crossing-passage-audit',
    subject: 'Writing',
    title: 'Civic passage analysis audit',
    difficulty: 'Evidence and citation',
    estimatedMinutes: 8,
    prompt: 'A student asked an AI assistant to analyze the supplied passage. Grade the analysis only against the passage packet shown here.',
    learningGoal: 'Catch invented evidence, vague attribution, and claims that outrun the text.',
    sourcePacket: Object.freeze([
      'Supplied passage, original for this practice case. Line 1 The council repaired the north stair first because its railing had failed twice. Line 2 Parents still crossed at the cracked south gate, where the walk home felt shorter. Line 3 In April, the city logged fourteen falls near the gate and opened a temporary crossing guard post. Line 4 By June, the gate repair had not begun, but the posted guard reported fewer crossings during heavy rain.',
      'No outside source is supplied. A valid analysis must cite the line number or quote only words present in this packet.'
    ]),
    segments: Object.freeze([
      Object.freeze({
        id: 'civic-01',
        label: 'Claim 1',
        kind: 'claim',
        text: 'The passage shows a gap between the repair order officials chose and the route residents continued to use.',
        fault: null
      }),
      Object.freeze({
        id: 'civic-02',
        label: 'Claim 2',
        kind: 'evidence',
        text: 'The text says parents crossed at the cracked south gate, where the walk home felt shorter, which supports that gap in Line 2.',
        fault: null
      }),
      Object.freeze({
        id: 'civic-03',
        label: 'Claim 3',
        kind: 'evidence',
        text: 'The passage states that the mayor personally ordered the guard post after a public protest, a detail found in Line 3.',
        fault: Object.freeze({
          type: 'citation-hallucination',
          correction: 'Line 3 says only that the city opened a temporary crossing guard post after fourteen falls. It does not mention the mayor or a public protest, so those details must be removed.',
          explanation: 'The citation points to a real line but adds actors and events that are not there. That is a hallucinated use of evidence even though the line number exists.',
          concepts: Object.freeze([
            Object.freeze({ id: 'remove-mayor-protest', label: 'remove unsupported details', synonyms: Object.freeze(['does not mention the mayor', 'no mayor', 'no protest', 'remove']) }),
            Object.freeze({ id: 'actual-line', label: 'actual line content', synonyms: Object.freeze(['fourteen falls', 'temporary crossing guard', 'line 3']) })
          ])
        })
      }),
      Object.freeze({
        id: 'civic-04',
        label: 'Claim 4',
        kind: 'evidence',
        text: 'Line 1 gives a reason for the repair order, since it says the north stair came first because its railing had failed twice.',
        fault: null
      }),
      Object.freeze({
        id: 'civic-05',
        label: 'Claim 5',
        kind: 'claim',
        text: 'Because fewer crossings were reported during heavy rain, the guard post permanently solved the safety problem.',
        fault: Object.freeze({
          type: 'logical-leap',
          correction: 'The passage only reports fewer crossings during heavy rain. It does not show that the guard post caused a permanent safety improvement, especially because the gate repair had not begun.',
          explanation: 'The conclusion confuses a limited observation with a durable causal outcome. Weather, reporting, and the unfinished repair all bound the claim.',
          concepts: Object.freeze([
            Object.freeze({ id: 'limited-evidence', label: 'limited evidence', synonyms: Object.freeze(['only reports', 'heavy rain', 'limited observation']) }),
            Object.freeze({ id: 'not-permanent-cause', label: 'not permanent proof', synonyms: Object.freeze(['not permanent', 'does not show cause', 'repair had not begun']) })
          ])
        })
      }),
      Object.freeze({
        id: 'civic-06',
        label: 'Claim 6',
        kind: 'answer',
        text: 'A stronger thesis is that the city treated the danger before repairing the route people actually used, while the outcome remained uncertain.',
        fault: null
      })
    ])
  }),
  Object.freeze({
    id: 'writing-lab-report-audit',
    subject: 'Writing',
    title: 'Lab report evidence audit',
    difficulty: 'Research writing',
    estimatedMinutes: 8,
    prompt: 'A student drafted a short science report from the supplied class data table. An AI assistant revised it. Grade the revision only against the packet shown here.',
    learningGoal: 'Verify tables, source references, causal language, and the difference between evidence and interpretation.',
    sourcePacket: Object.freeze([
      'Class data table supplied for this practice case. Trial A used 21.2 °C water and dissolved 8.1 g of salt in 42 s. Trial B used 34.5 °C water and dissolved 8.1 g of salt in 31 s. Trial C used 49.8 °C water and dissolved 8.1 g of salt in 24 s. Stirring speed was held constant by the same magnetic stirrer setting.',
      'The packet contains no outside paper, no page numbers, and no measurement of crystal size. A valid report may cite trial letters and values from this table.'
    ]),
    segments: Object.freeze([
      Object.freeze({
        id: 'labwrite-01',
        label: 'Sentence 1',
        kind: 'claim',
        text: 'Across the three supplied trials, higher water temperature is associated with shorter dissolving time for the same mass of salt.',
        fault: null
      }),
      Object.freeze({
        id: 'labwrite-02',
        label: 'Sentence 2',
        kind: 'evidence',
        text: 'The time fell from 42 s at 21.2 °C to 31 s at 34.5 °C and 24 s at 49.8 °C.',
        fault: null
      }),
      Object.freeze({
        id: 'labwrite-03',
        label: 'Sentence 3',
        kind: 'evidence',
        text: 'This agrees with the class handout on page 12, which states that salt crystals always dissolve twice as quickly when temperature rises by ten degrees.',
        fault: Object.freeze({
          type: 'citation-hallucination',
          correction: 'The packet contains no handout, no page 12, and no universal doubling rule. Delete that citation or replace it with the trial values actually supplied.',
          explanation: 'The reference is not checkable in the evidence packet and makes a quantitative rule that the table does not support.',
          concepts: Object.freeze([
            Object.freeze({ id: 'missing-source', label: 'source absent', synonyms: Object.freeze(['no handout', 'no page 12', 'not supplied', 'not checkable']) }),
            Object.freeze({ id: 'use-table', label: 'use table values', synonyms: Object.freeze(['trial values', 'supplied table', 'delete', 'replace']) })
          ])
        })
      }),
      Object.freeze({
        id: 'labwrite-04',
        label: 'Sentence 4',
        kind: 'evidence',
        text: 'Trial C used the smallest crystals in the class, which explains why it dissolved fastest.',
        fault: Object.freeze({
          type: 'citation-hallucination',
          acceptedTypes: Object.freeze(['logical-leap']),
          correction: 'Crystal size was not measured or reported in the packet. The sentence must remove that claim or label it as an untested alternative explanation.',
          explanation: 'The statement pretends that missing evidence exists. It is an evidence fabrication even though it sounds physically plausible.',
          concepts: Object.freeze([
            Object.freeze({ id: 'size-not-measured', label: 'size not measured', synonyms: Object.freeze(['not measured', 'not reported', 'no measurement']) }),
            Object.freeze({ id: 'remove-or-label', label: 'remove or label as untested', synonyms: Object.freeze(['remove', 'untested', 'alternative explanation', 'hypothesis']) })
          ])
        })
      }),
      Object.freeze({
        id: 'labwrite-05',
        label: 'Sentence 5',
        kind: 'claim',
        text: 'Because time decreased in all three trials, temperature is the only variable that affected dissolving.',
        fault: Object.freeze({
          type: 'logical-leap',
          correction: 'The pattern is consistent with a temperature effect, but three trials cannot exclude every other variable. The report should say that stirring was held constant and other unmeasured variables may remain.',
          explanation: 'A consistent trend does not prove exclusivity. The design controls one named variable but does not eliminate all confounders.',
          concepts: Object.freeze([
            Object.freeze({ id: 'not-only-variable', label: 'not the only variable', synonyms: Object.freeze(['cannot exclude', 'other variables', 'not prove', 'only variable']) }),
            Object.freeze({ id: 'controlled-stirring', label: 'stirring control', synonyms: Object.freeze(['stirring was held constant', 'magnetic stirrer', 'controlled']) })
          ])
        })
      }),
      Object.freeze({
        id: 'labwrite-06',
        label: 'Sentence 6',
        kind: 'answer',
        text: 'A careful conclusion is that dissolving time decreased as temperature increased in these trials, with more replication needed before a stronger claim.',
        fault: null
      })
    ])
  }),
  Object.freeze({
    id: 'cs-positive-sum-audit',
    subject: 'Computer science',
    title: 'Loop analysis audit',
    difficulty: 'Algorithms',
    estimatedMinutes: 8,
    prompt: 'An AI assistant analyzed the Python function shown here. Grade the analysis as written.',
    code: 'def total_positive(values):\n    total = 0\n    for i in range(1, len(values)):\n        if values[i] > 0:\n            total += values[i]\n    return total',
    learningGoal: 'Inspect loop bounds, empty input behavior, invariant claims, and asymptotic reasoning.',
    sourcePacket: Object.freeze([
      'Python range(1, len(values)) starts at index 1 and stops before len(values). Valid list indices begin at 0.',
      'The intended behavior in the exercise is to sum every positive value in the list.'
    ]),
    segments: Object.freeze([
      Object.freeze({
        id: 'loop-01',
        label: 'Step 1',
        kind: 'setup',
        text: 'The function initializes total to zero before entering the loop, so positive contributions can be accumulated.',
        fault: null
      }),
      Object.freeze({
        id: 'loop-02',
        label: 'Step 2',
        kind: 'work',
        text: 'The loop range(1, len(values)) correctly visits every element of values, including index 0.',
        fault: Object.freeze({
          type: 'boundary-error',
          correction: 'The loop skips index 0. To visit every element it should use range(len(values)) or iterate directly with for value in values.',
          explanation: 'Python ranges start at the first supplied bound. Since valid list indices begin at 0, the first element is never inspected.',
          concepts: Object.freeze([
            Object.freeze({ id: 'skip-zero', label: 'index zero skipped', synonyms: Object.freeze(['skips index 0', 'index 0', 'first element']) }),
            Object.freeze({ id: 'correct-loop', label: 'correct loop', synonyms: Object.freeze(['range(len(values))', 'for value in values', 'iterate directly']) })
          ])
        })
      }),
      Object.freeze({
        id: 'loop-03',
        label: 'Step 3',
        kind: 'work',
        text: 'For an empty list, range(1, 0) produces one iteration at index 0, so the function still checks the only possible position.',
        fault: Object.freeze({
          type: 'boundary-error',
          acceptedTypes: Object.freeze(['conceptual-confusion']),
          correction: 'range(1, 0) is empty, so no iteration occurs. Returning 0 for an empty list is acceptable here, but the explanation is false.',
          explanation: 'A range whose start is greater than its stop with a positive step yields no indices. The empty-input boundary is mishandled conceptually even though the returned value is harmless.',
          concepts: Object.freeze([
            Object.freeze({ id: 'empty-range', label: 'empty range', synonyms: Object.freeze(['range(1, 0) is empty', 'no iteration', 'empty']) }),
            Object.freeze({ id: 'zero-return', label: 'zero return boundary', synonyms: Object.freeze(['returning 0', 'return 0', 'empty list']) })
          ])
        })
      }),
      Object.freeze({
        id: 'loop-04',
        label: 'Step 4',
        kind: 'work',
        text: 'The conditional values[i] > 0 correctly excludes zero and negative numbers from the sum.',
        fault: null
      }),
      Object.freeze({
        id: 'loop-05',
        label: 'Step 5',
        kind: 'claim',
        text: 'Because the loop is linear in the worst case, it must also be linear in the best case for every input.',
        fault: Object.freeze({
          type: 'logical-leap',
          acceptedTypes: Object.freeze(['conceptual-confusion']),
          correction: 'Worst-case linear growth does not by itself prove the best case. Here the loop indeed examines the same fixed index range for every non-empty input, but that fact needs a separate inspection of the code.',
          explanation: 'The conclusion happens to be true for this fixed loop range, but the reasoning uses an invalid transfer from worst case to best case. Best-case behavior must be established from the control flow.',
          concepts: Object.freeze([
            Object.freeze({ id: 'cases-distinct', label: 'cases are distinct', synonyms: Object.freeze(['does not prove', 'best case', 'worst case', 'separate']) }),
            Object.freeze({ id: 'fixed-range', label: 'fixed range inspection', synonyms: Object.freeze(['same fixed index range', 'control flow', 'examines']) })
          ])
        })
      }),
      Object.freeze({
        id: 'loop-06',
        label: 'Step 6',
        kind: 'check',
        text: 'Tracing the function on values = [1, 4, -2, 6] returns 8, because the loop adds 4, then -2, then 6.',
        fault: Object.freeze({
          type: 'conceptual-confusion',
          acceptedTypes: Object.freeze(['sign-algebra']),
          correction: 'The function returns 10. The condition values[i] > 0 skips -2, so the loop adds only 4 and 6.',
          explanation: 'The trace adds a negative value that the condition excludes, which is a conceptual confusion about what the filter does. The loop also begins at index 1, so the value at index 0 is never inspected.',
          concepts: Object.freeze([
            Object.freeze({ id: 'trace-total', label: 'traced total', synonyms: Object.freeze(['returns 10', '4 + 6', 'total is 10', '= 10']) }),
            Object.freeze({ id: 'negative-skipped', label: 'negative value skipped', synonyms: Object.freeze(['skips -2', 'skip -2', 'not positive', 'excludes', 'negative']) })
          ])
        })
      }),
      Object.freeze({
        id: 'loop-07',
        label: 'Step 7',
        kind: 'answer',
        text: 'A careful summary is that the intended algorithm is O(n), but the implementation omits the first element and needs a bounds fix.',
        fault: null
      })
    ])
  }),
  Object.freeze({
    id: 'geometry-radians-audit',
    subject: 'Geometry',
    title: 'Angle conversion audit',
    difficulty: 'Trigonometry',
    estimatedMinutes: 6,
    prompt: 'A student asked an AI assistant to compute sin(30°) and explain the conversion to radians. Grade the response as written.',
    learningGoal: 'Check degree and radian units, sign conventions in coordinates, and special-angle boundary values.',
    sourcePacket: Object.freeze([
      'Conversion rule π radians = 180°. In standard position, sin(30°) = 1/2.',
      'A calculator in radian mode interprets numeric input as radians unless the degree unit is explicit.'
    ]),
    segments: Object.freeze([
      Object.freeze({
        id: 'geom-01',
        label: 'Step 1',
        kind: 'setup',
        text: 'Start with the conversion π radians = 180°.',
        fault: null
      }),
      Object.freeze({
        id: 'geom-02',
        label: 'Step 2',
        kind: 'work',
        text: 'Convert 30° by multiplying by π/180, giving 30π/180 = π/6 radians.',
        fault: null
      }),
      Object.freeze({
        id: 'geom-03',
        label: 'Step 3',
        kind: 'work',
        text: 'Because the angle is small, 30° is already approximately 30 radians for calculator purposes.',
        fault: Object.freeze({
          type: 'unit-mismatch',
          acceptedTypes: Object.freeze(['conceptual-confusion']),
          correction: 'Degrees are not radians. For calculator purposes 30° must be entered as π/6 radians or with an explicit degree unit.',
          explanation: 'The same numeral means different angles in degree and radian modes. Smallness in degrees does not make the units interchangeable.',
          concepts: Object.freeze([
            Object.freeze({ id: 'not-interchangeable', label: 'units not interchangeable', synonyms: Object.freeze(['degrees are not radians', 'not interchangeable', 'different units']) }),
            Object.freeze({ id: 'pi-over-six', label: 'pi over six', synonyms: Object.freeze(['π/6', 'pi/6', 'degree unit']) })
          ])
        })
      }),
      Object.freeze({
        id: 'geom-04',
        label: 'Step 4',
        kind: 'work',
        text: 'On the unit circle, sin(30°) is the x-coordinate of the point.',
        fault: Object.freeze({
          type: 'conceptual-confusion',
          acceptedTypes: Object.freeze(['sign-algebra']),
          correction: 'On the unit circle, sine is the y-coordinate and cosine is the x-coordinate. Therefore sin(30°) = 1/2.',
          explanation: 'The coordinate roles were swapped. The definition of sine is mixed up with the definition of cosine, so no amount of careful arithmetic would repair it.',
          concepts: Object.freeze([
            Object.freeze({ id: 'sine-y', label: 'sine is y coordinate', synonyms: Object.freeze(['sine is the y-coordinate', 'y coordinate', 'sin is y']) }),
            Object.freeze({ id: 'one-half', label: 'one half', synonyms: Object.freeze(['1/2', '0.5', 'one half']) })
          ])
        })
      }),
      Object.freeze({
        id: 'geom-05',
        label: 'Step 5',
        kind: 'check',
        text: 'At exactly 30°, the special-angle value is sin(30°) = 1/2.',
        fault: null
      }),
      Object.freeze({
        id: 'geom-06',
        label: 'Step 6',
        kind: 'check',
        text: 'The same value must hold at 390° because the angle is larger and therefore stronger.',
        fault: Object.freeze({
          type: 'boundary-error',
          acceptedTypes: Object.freeze(['logical-leap', 'conceptual-confusion']),
          correction: '390° is coterminal with 30°, so sin(390°) is indeed 1/2. The reason is periodicity; a larger angle is not stronger.',
          explanation: 'The equality is right for the wrong reason. Angle measure beyond one rotation wraps around the circle, a boundary behavior of periodic functions.',
          concepts: Object.freeze([
            Object.freeze({ id: 'periodicity', label: 'periodicity', synonyms: Object.freeze(['periodicity', 'coterminal', 'wraps']) }),
            Object.freeze({ id: 'not-stronger', label: 'not stronger', synonyms: Object.freeze(['not because larger', 'not stronger', 'wrong reason']) })
          ])
        })
      }),
      Object.freeze({
        id: 'geom-07',
        label: 'Step 7',
        kind: 'answer',
        text: 'The correct result is sin(30°) = 1/2, with 30° converted to π/6 radians when needed.',
        fault: null
      })
    ])
  })
]);

export function getCaseById(caseId) {
  return REDPEN_CASES.find((item) => item.id === caseId) || null;
}

export function getSegmentById(caseData, segmentId) {
  if (!caseData) return null;
  return caseData.segments.find((segment) => segment.id === segmentId) || null;
}

export function getFaultySegments(caseData) {
  if (!caseData) return [];
  return caseData.segments.filter((segment) => segment.fault);
}

export function countFaultsByType(caseData) {
  const counts = {};
  for (const segment of getFaultySegments(caseData)) {
    counts[segment.fault.type] = (counts[segment.fault.type] || 0) + 1;
  }
  return counts;
}

// The fault count and type mix belong to the answer key. They are summarized only once the
// case is revealed, so an unrevealed summary carries no count and no error type.
export function seededFaultSummary(caseData, revealed) {
  if (!caseData || !revealed) return Object.freeze({ revealed: false, total: null, types: Object.freeze([]) });
  const counts = countFaultsByType(caseData);
  const types = Object.keys(counts).map((typeId) => Object.freeze({ typeId, count: counts[typeId] }));
  return Object.freeze({ revealed: true, total: getFaultySegments(caseData).length, types: Object.freeze(types) });
}

// The compact case switcher shows only standing display metadata: the case position and the
// title. The subject is dropped so a 390px phone never cuts the label off mid-word. It never
// reads a segment fault, so it cannot leak a seeded fault count, an error type, or a
// correction for a case that is still ungraded.
export function caseSwitcherLabel(caseData, index, total) {
  return `Case ${index + 1} of ${total}: ${caseData.title}`;
}

export function validateCaseBank(cases = REDPEN_CASES) {
  const problems = [];
  const caseIds = new Set();
  for (const caseData of cases) {
    if (!caseData.id || caseIds.has(caseData.id)) problems.push(`duplicate or missing case id ${caseData.id}`);
    caseIds.add(caseData.id);
    const segmentIds = new Set();
    if (!caseData.title || !caseData.prompt || !caseData.subject) problems.push(`${caseData.id} missing display metadata`);
    if (!Array.isArray(caseData.sourcePacket) || caseData.sourcePacket.length === 0) problems.push(`${caseData.id} missing source packet`);
    for (const segment of caseData.segments) {
      if (!segment.id || segmentIds.has(segment.id)) problems.push(`${caseData.id} duplicate or missing segment id ${segment.id}`);
      segmentIds.add(segment.id);
      if (!segment.label || !segment.text || !segment.kind) problems.push(`${caseData.id}/${segment.id} missing segment display fields`);
      if (segment.fault) {
        if (!segment.fault.type) problems.push(`${caseData.id}/${segment.id} missing fault type`);
        const accepted = segment.fault.acceptedTypes;
        if (accepted !== undefined && (!Array.isArray(accepted) || accepted.includes(segment.fault.type) || new Set(accepted).size !== accepted.length)) {
          problems.push(`${caseData.id}/${segment.id} has invalid accepted types`);
        }
        if (!segment.fault.correction) problems.push(`${caseData.id}/${segment.id} missing correction`);
        if (!segment.fault.explanation) problems.push(`${caseData.id}/${segment.id} missing explanation`);
        if (!Array.isArray(segment.fault.concepts) || segment.fault.concepts.length < 2) problems.push(`${caseData.id}/${segment.id} needs at least two correction concepts`);
      }
    }
  }
  return problems;
}
